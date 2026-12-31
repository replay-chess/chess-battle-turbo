/**
 * set-membership.ts (phase-07 plan 6.6, T9) on a real Postgres after `prisma migrate deploy`, on a pool user put in the
 * `coach-lapsing` state by the P7 persona writer (an active trial with the G-01 game):
 *   - `--status expired` flips the membership columns in the database (no longer entitled per the SQL predicate the
 *     worker uses, the trial ended now, membershipEndedAt = now, subscriptionSourceAt cleared);
 *   - the `entitlement:changed` emit reaches a socket endpoint that checks it exactly as the socket server does (HMAC
 *     over the exact bytes with the key ring, kid `web`, INTERNAL_POLICY path and event, EmitBody, the user-room target,
 *     P4's EntitlementChangedEvent with `entitled:false`), and a ring that signs with another kid sends nothing;
 *   - Clerk claims are synced only with a development key and a Clerk user id (a fake Clerk endpoint records the call);
 *   - `--status trialing` / `active` give access back, `--dry-run` writes nothing.
 * Skipped unless TEST_DATABASE_URL is set (a local Docker Postgres or the CI service; never Neon).
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { entitledSql } from "@repo/db/billing/entitled-sql";
import { writeP07Persona } from "@repo/db/seed/p07-personas";
import { p07Billing, getP07PersonaState } from "@repo/db/seed/p07-persona-states";
import { kidMayCall, kidMayEmit, parseKeyRing, ReplayGuard, verifyInternal } from "@repo/contracts/internal/auth";
import { EmitBody } from "@repo/contracts/socket/internal";
import { EntitlementChangedEvent } from "@repo/contracts/socket/user";
import { setMembership } from "./set-membership";

const url = process.env.TEST_DATABASE_URL;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1"]);
const RUN = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
const NOW = new Date("2026-11-12T19:00:00.000Z");
const WEB_SECRET = `web:${randomBytes(32).toString("base64")}`;

type Captured = { status: number; kid?: string; path?: string; body?: unknown };

describe("set-membership (Postgres)", { skip: url && LOCAL.has(new URL(url).hostname) ? false : "TEST_DATABASE_URL (local) not set" }, () => {
  let prisma: PrismaClient;
  let server: ReturnType<typeof createServer>;
  let socketUrl = "";
  const captured: Captured[] = [];
  const replay = new ReplayGuard();
  const email = `p7setm-${RUN}@test.invalid`;
  let userId = 0n;
  let userRef = "";

  /** What the socket server's /internal/emit checks, in its order (size, HMAC, policy, body). */
  function socketCheck(headers: IncomingHttpHeaders, method: string, path: string, raw: string): Captured {
    const v = verifyInternal({ headers, method, path, body: raw, keys: parseKeyRing(WEB_SECRET), nowMs: Date.now(), replay });
    if (!v.ok) return { status: 401 };
    if (!kidMayCall(v.kid, path)) return { status: 403, kid: v.kid };
    const body = EmitBody.safeParse(JSON.parse(raw));
    if (!body.success || !kidMayEmit(v.kid, body.data.event)) return { status: 400, kid: v.kid };
    return { status: 200, kid: v.kid, path, body: body.data };
  }

  const env = (over: Record<string, string> = {}) => ({
    NEXT_PUBLIC_APP_ENV: "test",
    DIRECT_URL: url!,
    INTERNAL_API_SECRET: WEB_SECRET,
    NEXT_PUBLIC_WEBSOCKET_URL: socketUrl,
    E2E_POOL_05_EMAIL: email,
    ...over,
  });
  const quiet = { log: () => {} };

  before(async () => {
    prisma = new PrismaClient({ datasourceUrl: url });
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c: Buffer) => (raw += c.toString("utf8")));
      req.on("end", () => {
        const r = socketCheck(req.headers, req.method ?? "", req.url ?? "", raw);
        captured.push(r);
        res.writeHead(r.status, { "content-type": "application/json" }).end(r.status === 200 ? '{"delivered":1}' : "{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    socketUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const [u] = await prisma.$queryRaw<{ id: bigint; ref: string }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, onboarded, "timeZone", "updatedAt")
      VALUES (${`csm${RUN}`.slice(0, 25).padEnd(21, "0")}, ${`code-sm-${RUN}`}, ${`local_sm_${RUN}`}, ${email}, 'TestPool05 E2E', true, 'UTC', now())
      RETURNING id, "referenceId" AS ref`);
    userId = u!.id;
    userRef = u!.ref;
    // The coach-lapsing persona: P1's billing UPDATE (the persona's columns), then the P7 writer (G-01 game, nothing used).
    const b = p07Billing(getP07PersonaState("coach-lapsing"), NOW);
    const ts = (d: Date | null) => (d ? d.toISOString().replace("Z", "") : null);
    await prisma.$executeRaw(Prisma.sql`
      UPDATE users SET plan = ${b.plan}, "planInterval" = ${b.planInterval}, "subscriptionId" = ${`e2e_persona_${email}`},
             "subscriptionStatus" = ${b.subscriptionStatus}, "subscriptionProductId" = ${b.subscriptionProductId},
             "currentPeriodEnd" = ${ts(b.currentPeriodEnd)}::timestamp, "cancelAtPeriodEnd" = false,
             "subscriptionUpdatedAt" = ${ts(b.subscriptionUpdatedAt)}::timestamp, "trialStartedAt" = ${ts(b.trialStartedAt)}::timestamp,
             "trialEndsAt" = ${ts(b.trialEndsAt)}::timestamp WHERE id = ${userId}`);
    await writeP07Persona(prisma, email, "coach-lapsing", { now: NOW });
  });
  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await prisma.$disconnect();
  });

  async function state() {
    const [r] = await prisma.$queryRaw<{ entitled: boolean; status: string; trialEndsAt: Date | null; endedAt: Date | null; source: Date | null }[]>(Prisma.sql`
      SELECT ${entitledSql("u", NOW)} AS entitled, u."subscriptionStatus" AS status, u."trialEndsAt", u."membershipEndedAt" AS "endedAt",
             u."subscriptionSourceAt" AS source
        FROM users u WHERE u.id = ${userId}`);
    return r!;
  }

  it("expired: the columns flip, the signed entitlement:changed reaches the user room, Clerk is left alone", async () => {
    assert.equal((await state()).entitled, true, "coach-lapsing starts entitled (in its trial)");
    await prisma.$executeRaw(Prisma.sql`UPDATE users SET "subscriptionSourceAt" = ${NOW.toISOString().replace("Z", "")}::timestamp WHERE id = ${userId}`);
    captured.length = 0;
    const clerkCalls: string[] = [];
    const clerkFetch = (async (u: string | URL | Request) => {
      clerkCalls.push(String(u));
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const r = await setMembership("5", "expired", { env: env({ CLERK_SECRET_KEY: "sk_test_fake" }), now: NOW, clerkFetch, ...quiet });
    assert.deepEqual([r.applied, r.entitled, r.emitted, r.claims], [true, false, true, "skipped"], "googleId is not a Clerk id: no Clerk call");
    assert.equal(clerkCalls.length, 0);

    const s = await state();
    assert.equal(s.entitled, false);
    assert.equal(s.status, "expired");
    assert.equal(s.trialEndsAt!.getTime(), NOW.getTime(), "the running trial ended with it");
    assert.equal(s.endedAt!.getTime(), NOW.getTime());
    assert.equal(s.source, null, "the next real webhook is never judged stale");

    assert.equal(captured.length, 1);
    const c = captured[0]!;
    assert.equal(c.status, 200, "the socket-side checks accepted it");
    assert.equal(c.kid, "web");
    assert.equal(c.path, "/internal/emit");
    const body = c.body as { targets: unknown; event: string; data: unknown; dedupeKey?: string };
    assert.deepEqual(body.targets, [{ userRef }]);
    assert.equal(body.event, "entitlement:changed");
    assert.ok(body.dedupeKey?.startsWith("entitlement:changed:"));
    const ev = EntitlementChangedEvent.parse(body.data);
    assert.deepEqual(ev, r.event);
    assert.equal(ev.entitlement.entitled, false);
    assert.equal(ev.entitlement.member, false);
    assert.equal(ev.subscriptionUpdatedAt, NOW.toISOString());
  });

  it("Clerk claims sync only with a development key and a Clerk user", async () => {
    await prisma.$executeRaw(Prisma.sql`UPDATE users SET "googleId" = ${`user_p7${RUN}`} WHERE id = ${userId}`);
    try {
      const calls: { url: string; method: string; body: string }[] = [];
      const clerkFetch = (async (u: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(u), method: init?.method ?? "GET", body: String(init?.body ?? "") });
        return new Response("{}", { status: 200 });
      }) as typeof fetch;
      const live = await setMembership("5", "trialing", { env: env({ CLERK_SECRET_KEY: "sk_live_fake" }), now: NOW, clerkFetch, ...quiet });
      assert.equal(live.claims, "skipped");
      assert.equal(calls.length, 0, "a production key is never used");
      const dev = await setMembership("5", "trialing", { env: env({ CLERK_SECRET_KEY: "sk_test_fake" }), now: NOW, clerkFetch, ...quiet });
      assert.equal(dev.claims, "synced");
      assert.equal(calls.length, 1);
      assert.equal(calls[0]!.method, "PATCH");
      assert.match(calls[0]!.url, /\/users\/user_p7[^/]+\/metadata$/);
      const md = JSON.parse(calls[0]!.body).public_metadata as { entitled: boolean; v: number };
      assert.deepEqual([md.v, md.entitled], [1, true]);
      assert.equal((await state()).entitled, true, "trialing gives access back");
    } finally {
      await prisma.$executeRaw(Prisma.sql`UPDATE users SET "googleId" = ${`local_sm_${RUN}`} WHERE id = ${userId}`);
    }
  });

  it("a ring that signs with another kid sends nothing; --dry-run writes nothing", async () => {
    captured.length = 0;
    const r = await setMembership("5", "active", { env: env({ INTERNAL_API_SECRET: `wk:${randomBytes(32).toString("base64")}` }), now: NOW, ...quiet });
    assert.deepEqual([r.applied, r.entitled, r.emitted], [true, true, false]);
    assert.equal(captured.length, 0, "nothing reached the socket");

    const before = await state();
    const dry = await setMembership("5", "on_hold", { env: env(), now: NOW, dryRun: true, ...quiet });
    assert.deepEqual([dry.applied, dry.entitled, dry.event], [false, false, null]);
    assert.deepEqual(await state(), before);
    assert.equal(captured.length, 0);
  });
});
