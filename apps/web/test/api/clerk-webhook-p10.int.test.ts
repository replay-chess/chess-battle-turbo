/**
 * P10's part of the Clerk webhook on a real Postgres (phase-10 plan §7.5 "Clerk", §8.6, §8.12), behind P1's svix
 * check (tested by P1): `handleClerkEventV3` with Clerk's payloads (the SDK is not called; no live Clerk account
 * change). With `account-v3` on for the member:
 *   - `user.created`: P1 provisions the row, then the §8.6 generated username and the display name from the Clerk name;
 *   - `user.updated` with a new verified primary email: P1 writes it; P10 adds one `account.email_changed` audit row
 *     (no address in it), the `email_changed` ACCOUNT email (email only) and, in `after()`, the provider customer's email
 *     through the provider registry (the in-memory adapter) — a provider failure leaves a BILLING_CUSTOMER_SYNC job
 *     (`billingcust:<userId>`) for the worker;
 *   - `user.deleted`: the hard delete (`source = clerk`, the Clerk step skipped), idempotent on a redelivery.
 * With the flag off each event is exactly P1's (no username, no audit/email/job, a soft `isActive = false`).
 * Skipped unless TEST_DATABASE_URL is set. Never Neon.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { createMemoryProvider } from "@/lib/billing/providers/memory";
import { installTestDeps } from "../helpers/route-harness";
import { runId } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const ENV = { HASH_PEPPER: randomBytes(32).toString("hex"), ACCOUNT_DATA_KEYS: `t1:${randomBytes(32).toString("base64")}` } as const;

describe("P10 Clerk webhook (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let flag = true;
  const saved = new Map<string, string | undefined>();
  const restores: (() => void)[] = [];
  const customerEmails: [string, string][] = [];
  let providerFails = false;
  const clerkIds: string[] = [];
  const deletionIds: string[] = [];

  before(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      saved.set(k, process.env[k]);
      process.env[k] = v;
    }
    db = new PrismaClient();
    const [hook, dispatch, billing, profile, kick] = await Promise.all([
      import("@/lib/account/clerk-webhook.server"),
      import("@/lib/notify/dispatch-policy.server"),
      import("@/lib/billing/providers"),
      import("@/lib/services/profile"),
      import("@/lib/services/analysis/kick"),
    ]);
    restores.push(hook.setClerkWebhookFlag(async () => flag));
    restores.push(dispatch.setAccountV3Check(async () => flag));
    restores.push(profile.setPlayerPurger({ page: () => undefined, cdn: async () => undefined }));
    restores.push(kick.setKickTransport(async () => new Response(JSON.stringify({ draining: false, nextRunAt: null }), { status: 202 })));
    const provider = createMemoryProvider();
    provider.updateCustomerEmail = async (customerId, email) => {
      if (providerFails) throw new Error("provider down");
      customerEmails.push([customerId, email]);
    };
    restores.push(billing.setBillingProviderForTests(provider));
    restores.push(installTestDeps({}).restore);
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    const users = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE "googleId" = ANY(${clerkIds})`);
    const ids = users.map((u) => String(u.id));
    if (ids.length) {
      await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "userId" = ANY(${ids}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM audit_logs WHERE "actorUserId" = ANY(${ids}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${ids}::bigint[])`);
    }
    for (const id of deletionIds) {
      await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "dedupeKey" = ${`purge:${id}`}`);
      await db.$executeRaw(Prisma.sql`DELETE FROM account_deletions WHERE id = ${id}`);
    }
    await db.$disconnect();
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const payload = (id: string, email: string, first = "Kira", last = "Okafor") => ({
    id,
    email_addresses: [{ id: `idn_${id}`, email_address: email, verification: { status: "verified" } }],
    primary_email_address_id: `idn_${id}`,
    first_name: first,
    last_name: last,
    image_url: null,
  });

  async function deliver(type: string, data: unknown, eventId = `msg_${randomBytes(6).toString("hex")}`) {
    const { handleClerkEventV3 } = await import("@/lib/account/clerk-webhook.server");
    const tasks: (() => unknown)[] = [];
    const outcome = await handleClerkEventV3({ type, data }, { now: new Date(), eventId, after: (t) => void tasks.push(t) });
    for (const t of tasks) await t();
    return outcome;
  }
  const userRow = async (clerkId: string) =>
    (
      await db.$queryRaw<{ id: bigint; username: string | null; displayName: string | null; email: string; isActive: boolean }[]>(
        Prisma.sql`SELECT id, username, "displayName", email, "isActive" FROM users WHERE "googleId" = ${clerkId}`,
      )
    )[0] ?? null;

  it("user.created: the generated username and display name (flag on); none with the flag off", async () => {
    const on = `user_p10wh_on_${run}`;
    const off = `user_p10wh_off_${run}`;
    clerkIds.push(on, off);
    flag = true;
    await deliver("user.created", payload(on, `wh-on-${run}@example.test`, "Kira", "Okafor"));
    const a = await userRow(on);
    assert.ok(a);
    assert.match(a.username ?? "", /^kira_okafor_[a-z2-7]{4}$/);
    assert.equal(a.displayName, "Kira Okafor");
    flag = false;
    await deliver("user.created", payload(off, `wh-off-${run}@example.test`));
    const b = await userRow(off);
    assert.ok(b);
    assert.equal(b.username, null, "flag off: P1's provisioning only");
    flag = true;
  });

  it("user.updated: a new verified email → audit (no address), email_changed email, customer email via the seam; a failure queues the sync job", async () => {
    const id = `user_p10wh_on_${run}`;
    const row = (await userRow(id))!;
    await db.$executeRaw(Prisma.sql`UPDATE users SET "billingCustomerId" = ${`cus_wh_${run}`} WHERE id = ${row.id}`);
    const next = `wh-new-${run}@example.test`;
    await deliver("user.updated", payload(id, next, "Kira", "Okafor"), `msg_upd_${run}`);
    assert.equal((await userRow(id))!.email, next);
    const audits = await db.$queryRaw<{ meta: Record<string, unknown> }[]>(
      Prisma.sql`SELECT meta FROM audit_logs WHERE action = 'account.email_changed' AND "actorUserId" = ${row.id}`,
    );
    assert.equal(audits.length, 1);
    assert.ok(!JSON.stringify(audits[0]!.meta).includes("@"), "no address in the audit row");
    const notes = await db.$queryRaw<{ kind: string; emailStatus: string; pushStatus: string; data: Record<string, unknown> }[]>(
      Prisma.sql`SELECT kind::text AS kind, "emailStatus"::text AS "emailStatus", "pushStatus"::text AS "pushStatus", data FROM notifications WHERE "userId" = ${row.id}`,
    );
    assert.equal(notes.length, 1);
    assert.deepEqual([notes[0]!.kind, notes[0]!.emailStatus, notes[0]!.pushStatus, notes[0]!.data.template], ["ACCOUNT", "PENDING", "SKIPPED", "email_changed"]);
    assert.deepEqual(customerEmails, [[`cus_wh_${run}`, next]]);

    providerFails = true;
    const third = `wh-third-${run}@example.test`;
    await deliver("user.updated", payload(id, third, "Kira", "Okafor"));
    providerFails = false;
    const jobs = await db.$queryRaw<{ dedupeKey: string; status: string }[]>(
      Prisma.sql`SELECT "dedupeKey", status::text AS status FROM jobs WHERE kind = 'BILLING_CUSTOMER_SYNC' AND "userId" = ${row.id}`,
    );
    assert.deepEqual(jobs, [{ dedupeKey: `billingcust:${row.id}`, status: "QUEUED" }]);

    // An update that does not change the email adds nothing.
    await deliver("user.updated", payload(id, third, "Kira", "O."));
    assert.equal(
      Number((await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM audit_logs WHERE action = 'account.email_changed' AND "actorUserId" = ${row.id}`))[0]!.n),
      2,
    );
  });

  it("user.deleted: flag off → P1's soft delete; flag on → the hard delete (Clerk step skipped), idempotent", async () => {
    const off = `user_p10wh_off_${run}`;
    flag = false;
    await deliver("user.deleted", { id: off, deleted: true });
    assert.equal((await userRow(off))?.isActive, false);

    flag = true;
    const on = `user_p10wh_on_${run}`;
    const ref = (await db.$queryRaw<{ ref: string }[]>(Prisma.sql`SELECT "referenceId" AS ref FROM users WHERE "googleId" = ${on}`))[0]!.ref;
    const outcome = await deliver("user.deleted", { id: on, deleted: true });
    assert.equal(outcome.status, "applied");
    assert.equal(await userRow(on), null);
    const del = (
      await db.$queryRaw<{ id: string; source: string; clerkUserId: string | null; steps: Record<string, { status: string }> }[]>(
        Prisma.sql`SELECT id, source, "clerkUserId", steps FROM account_deletions WHERE "posthogDistinctId" = ${ref}`,
      )
    )[0]!;
    deletionIds.push(del.id);
    assert.equal(del.source, "clerk");
    assert.equal(del.clerkUserId, null);
    assert.equal(del.steps.clerk_delete!.status, "skipped");
    assert.equal((await deliver("user.deleted", { id: on, deleted: true })).status, "unmatched", "a redelivery finds nothing");
  });
});
