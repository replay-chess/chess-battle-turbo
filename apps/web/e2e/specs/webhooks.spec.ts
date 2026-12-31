// Webhooks (phase-01 plan §7.7, §12.3; 1B·F4b; DESIGN "Webhook"). @p1 @local-only
//
// No browser. Signs real payloads itself with the run's test secrets: the payment provider's (POLAR_WEBHOOK_SECRET,
// Standard Webhooks, through fixtures/billing-webhook.ts; playwright.config.ts sets one per run for the web) and
// Clerk's (CLERK_WEBHOOK_SIGNING_SECRET: Svix, .env.test), which must equal the server's. Against a deployed site the
// secrets differ, hence @local-only.
//
// Billing: a valid delivery applies once (the provider object's `modified_at` is the version); a redelivery of the same
// webhook-id is a duplicate with one row; an older version is stale; a bad signature, a tampered body or a stale
// signing time is 401 and claims nothing; a payload version other than the pinned one is 400.
//
// Works only on throwaway rows it creates (e2e-webhook*-<run>@chessbattle.dev, fake Clerk ids) and
// removes them afterwards with their webhook_events rows.
//
//   cd apps/web && set -a && source .env.test && set +a && PW_REUSE_SERVER=1 npx playwright test e2e/specs/webhooks.spec.ts
import { randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { Webhook } from "standardwebhooks";
import type { PrismaClient } from "@repo/db";
import { throwawayEmail } from "../fixtures/users";
import { ACCOUNT_V3_ON } from "../fixtures/account-v3";
import {
  BILLING_WEBHOOK_SKIP_REASON,
  OLD_WEBHOOK_VERSION,
  WEBHOOK_PATH,
  billingSubscription,
  billingWebhookSecret,
  newWebhookSecret,
  postBillingWebhook,
  signBillingWebhook,
  type SignOptions,
} from "../fixtures/billing-webhook";
import { BILLING_PROVIDER_INFO } from "../../lib/billing/providers/info";

const BILLING_SECRET = billingWebhookSecret() ?? "";
const CLERK_SECRET = process.env.CLERK_WEBHOOK_SIGNING_SECRET ?? "";
const PROVIDER = BILLING_PROVIDER_INFO.id;

const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;

type Reply = { status: number; body: { data?: { received?: boolean; duplicate?: boolean }; error?: { code?: string } } };

async function post(request: APIRequestContext, path: string, body: string, headers: Record<string, string>): Promise<Reply> {
  const res = await request.post(path, { data: body, headers: { "content-type": "application/json", ...headers } });
  return { status: res.status(), body: (await res.json().catch(() => ({}))) as Reply["body"] };
}

async function billing(request: APIRequestContext, type: string, data: unknown, opts: SignOptions = {}): Promise<Reply> {
  const res = await postBillingWebhook(request, signBillingWebhook(type, data, opts));
  let body: Reply["body"] = {};
  try {
    body = JSON.parse(res.body) as Reply["body"];
  } catch {
    // not JSON
  }
  return { status: res.status, body };
}

function svixHeaders(id: string, body: string, secret = CLERK_SECRET): Record<string, string> {
  const at = new Date();
  return {
    "svix-id": id,
    "svix-timestamp": String(Math.floor(at.getTime() / 1000)),
    "svix-signature": new Webhook(secret).sign(id, at, body),
  };
}

function userCode(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  return Array.from(randomBytes(6), (b) => alphabet[b % alphabet.length]).join("");
}

test.describe("webhooks @p1 @local-only", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(!BILLING_SECRET || !CLERK_SECRET, `${BILLING_WEBHOOK_SKIP_REASON}; CLERK_WEBHOOK_SIGNING_SECRET not in .env.test`);

  let db: PrismaClient;
  const billingEmail = throwawayEmail("webhook", run);
  const clerkEmail = throwawayEmail("webhookc", run);
  const clerkId = `user_e2ewh_${run}`;
  const customerId = crypto.randomUUID();
  const subscriptionId = crypto.randomUUID();
  const eventId = (n: string) => `msg_e2ewh_${run}_${n}`;
  let userId: bigint;
  let customerRef: string;

  test.beforeAll(async () => {
    const { PrismaClient } = await import("@repo/db");
    db = new PrismaClient();
    const user = await db.user.create({
      data: { googleId: `user_e2ewh_pay_${run}`, email: billingEmail, name: "Webhook E2E", code: userCode() },
      select: { id: true, referenceId: true },
    });
    userId = user.id;
    customerRef = user.referenceId;
  });

  test.afterAll(async () => {
    if (!db) return;
    await db.$executeRawUnsafe(`DELETE FROM webhook_events WHERE "eventId" LIKE $1`, `msg_e2ewh_${run}_%`);
    await db.user.deleteMany({ where: { email: { in: [billingEmail, clerkEmail] } } });
    await db.$disconnect();
  });

  const subscription = (status: "active" | "past_due", modifiedAt: Date) =>
    billingSubscription({ customerRef, customerId, email: billingEmail, subscriptionId, status, modifiedAt, startedAt: new Date(Date.now() - 86_400_000) });

  test("billing: applied once, a redelivery is a duplicate with one row, an older version is stale", async ({ request }) => {
    const t2 = new Date(Date.now() - 60_000);
    const data = subscription("active", t2);

    const first = await billing(request, "subscription.active", data, { id: eventId("1") });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data).toEqual({ received: true, duplicate: false });

    const applied = await db.user.findUniqueOrThrow({ where: { id: userId } });
    expect(applied.subscriptionStatus).toBe("active");
    expect(applied.subscriptionId).toBe(subscriptionId);
    expect(applied.billingCustomerId).toBe(customerId);
    expect(applied.subscriptionSourceAt?.getTime()).toBe(t2.getTime());

    // The provider redelivers the same event (same webhook-id, signed again at its own time).
    const replay = await billing(request, "subscription.active", data, { id: eventId("1") });
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual({ received: true, duplicate: true });
    const rows = await db.webhookEvent.findMany({ where: { provider: PROVIDER, eventId: eventId("1") } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("applied");
    expect(rows[0]!.userId).toBe(userId);
    expect(rows[0]!.payload).not.toBeNull();
    expect(JSON.stringify(rows[0]!.payload), "the stored payload has no email").not.toContain(billingEmail);

    // An older version of the same subscription arrives late: nothing is written.
    const t1 = new Date(t2.getTime() - 3_600_000);
    const late = await billing(request, "subscription.updated", subscription("past_due", t1), { id: eventId("2") });
    expect(late.status).toBe(200);
    expect(late.body.data).toEqual({ received: true, duplicate: false });
    const stale = await db.webhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider: PROVIDER, eventId: eventId("2") } } });
    expect(stale.status).toBe("stale");
    const unchanged = await db.user.findUniqueOrThrow({ where: { id: userId } });
    expect(unchanged.subscriptionStatus).toBe("active");
    expect(unchanged.subscriptionUpdatedAt?.getTime()).toBe(applied.subscriptionUpdatedAt?.getTime());
    expect(unchanged.subscriptionSourceAt?.getTime()).toBe(t2.getTime());
  });

  test("billing: a bad signature, a tampered body or a stale signing time is 401 and claims nothing", async ({ request }) => {
    const data = subscription("active", new Date());
    const forged = await billing(request, "subscription.active", data, { id: eventId("bad"), secret: newWebhookSecret() });
    expect(forged.status).toBe(401);
    expect(forged.body.error?.code).toBe("unauthorized");
    const signed = signBillingWebhook("subscription.active", data, { id: eventId("bad2") });
    const tampered = await post(request, WEBHOOK_PATH, signed.body.replace('"active"', '"canceled"'), signed.headers);
    expect(tampered.status).toBe(401);
    // Signed six minutes ago: outside the ±5 minute window (a captured delivery replayed later).
    const old = await billing(request, "subscription.active", data, { id: eventId("bad3"), signedAt: new Date(Date.now() - 6 * 60_000) });
    expect(old.status).toBe(401);
    const unsigned = await post(request, WEBHOOK_PATH, signed.body, { "webhook-id": eventId("bad4") });
    expect(unsigned.status).toBe(401);
    expect(await db.webhookEvent.count({ where: { eventId: { in: [eventId("bad"), eventId("bad2"), eventId("bad3"), eventId("bad4")] } } })).toBe(0);
  });

  test("billing: a payload of another API version is 400 and claims nothing; an unknown event type is ignored", async ({ request }) => {
    const data = subscription("active", new Date());
    const wrong = await billing(request, "subscription.active", data, { id: eventId("v"), apiVersion: OLD_WEBHOOK_VERSION });
    expect(wrong.status).toBe(400);
    expect(await db.webhookEvent.count({ where: { eventId: eventId("v") } })).toBe(0);
    const other = await billing(request, "benefit_grant.created", { id: crypto.randomUUID() }, { id: eventId("ign") });
    expect(other.status).toBe(200);
    const ignored = await db.webhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider: PROVIDER, eventId: eventId("ign") } } });
    expect(ignored.status).toBe("ignored");
  });

  const clerkUser = (firstName: string) => ({
    id: clerkId,
    object: "user",
    first_name: firstName,
    last_name: "Hook",
    image_url: "https://img.clerk.com/e2e.png",
    primary_email_address_id: `idn_${run}`,
    email_addresses: [{ id: `idn_${run}`, email_address: clerkEmail, verification: { status: "verified" } }],
    public_metadata: {},
  });
  const clerkEvent = (type: string, data: unknown) =>
    JSON.stringify({ object: "event", type, timestamp: Date.now(), instance_id: "ins_e2e", data });

  test("Clerk: user.created provisions once with the payload stored as NULL; updated; deleted", async ({ request }) => {
    const created = clerkEvent("user.created", clerkUser("Web"));
    const first = await post(request, "/api/webhook/clerk", created, svixHeaders(eventId("c1"), created));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data).toEqual({ received: true, duplicate: false });

    const row = await db.user.findUniqueOrThrow({ where: { googleId: clerkId }, include: { stats: true } });
    expect(row.email).toBe(clerkEmail);
    expect(row.name).toBe("Web Hook");
    expect(row.code).toMatch(/^[A-Z0-9]{6}$/);
    expect(row.stats).not.toBeNull();

    const replay = await post(request, "/api/webhook/clerk", created, svixHeaders(eventId("c1"), created));
    expect(replay.body.data).toEqual({ received: true, duplicate: true });
    const events = await db.webhookEvent.findMany({ where: { provider: "clerk", eventId: eventId("c1") } });
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toBeNull();
    expect(events[0]!.status).toBe("applied");
    expect(events[0]!.userId).toBe(row.id);
    expect(await db.user.count({ where: { email: clerkEmail } })).toBe(1);

    const updated = clerkEvent("user.updated", clerkUser("Renamed"));
    expect((await post(request, "/api/webhook/clerk", updated, svixHeaders(eventId("c2"), updated))).status).toBe(200);
    expect((await db.user.findUniqueOrThrow({ where: { googleId: clerkId } })).name).toBe("Renamed Hook");

    const deleted = clerkEvent("user.deleted", { id: clerkId, object: "user", deleted: true });
    expect((await post(request, "/api/webhook/clerk", deleted, svixHeaders(eventId("c3"), deleted))).status).toBe(200);
    if (ACCOUNT_V3_ON) {
      // P10 (plan §7.5, §8.12): with account-v3 a Clerk-side deletion runs the account deletion: the row is gone and
      // the outbox row records the source (no Clerk step: the user is already gone at Clerk).
      expect(await db.user.findUnique({ where: { googleId: clerkId } })).toBeNull();
      const outbox = await db.$queryRawUnsafe<{ source: string; clerkUserId: string | null }[]>(
        `SELECT source, "clerkUserId" FROM account_deletions WHERE "emailHash" IS NOT NULL ORDER BY "requestedAt" DESC LIMIT 1`,
      );
      expect(outbox[0]).toEqual({ source: "clerk", clerkUserId: null });
    } else {
      expect((await db.user.findUniqueOrThrow({ where: { googleId: clerkId } })).isActive).toBe(false);
    }

    const other = clerkEvent("session.created", { id: "sess_x" });
    expect((await post(request, "/api/webhook/clerk", other, svixHeaders(eventId("c4"), other))).status).toBe(200);
    const ignored = await db.webhookEvent.findUniqueOrThrow({
      where: { provider_eventId: { provider: "clerk", eventId: eventId("c4") } },
    });
    expect(ignored.status).toBe("ignored");
    expect(ignored.payload).toBeNull();
  });

  test("Clerk: a bad signature is 401", async ({ request }) => {
    const body = clerkEvent("user.deleted", { id: clerkId, deleted: true });
    const forged = svixHeaders(eventId("cbad"), body, `whsec_${randomBytes(32).toString("base64")}`);
    const res = await post(request, "/api/webhook/clerk", body, forged);
    expect(res.status).toBe(401);
    expect(await db.webhookEvent.count({ where: { eventId: eventId("cbad") } })).toBe(0);
  });
});
