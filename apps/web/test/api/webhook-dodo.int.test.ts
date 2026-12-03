/**
 * What Phase 10 adds to the payment webhook (phase-10 plan §7.5; §12.2 `webhook-dodo.test.ts`) on a real Postgres,
 * through the real route (Standard Webhooks signature, `webhook_events` claim, the compare-and-set) and WP3A's real
 * producers (notification rows + their dispatch jobs):
 *   - `payment.failed` creates ONE `PAYMENT_FAILED` notification (dedupe `payfail:<paymentId>`, a redelivery adds none)
 *     and emits `entitlement:changed {cause:"payment_failed"}`;
 *   - `payment.succeeded` clears the stored failure and emits `{cause:"payment_succeeded"}`;
 *   - the first trialing snapshot inserts one `TRIAL_ENDING` row at `trialEndsAt − 48 h`;
 *   - `subscription.renewed` after a pause (next billing date past `pausedUntil`) clears the pause window;
 *   - `scheduled_change` lands in `scheduledPlanKey` / `scheduledChangeAt` and emits `{cause:"scheduled_change"}`;
 *   - an event older than the stored source time changes nothing; a duplicate `webhook-id` answers `duplicate: true`;
 *   - with `account-v3` off for the member the producers write nothing.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { RouteHandler } from "@/lib/api/route";
import { dodoSubscription, signedDodo } from "../helpers/billing-world";
import { membershipWorld, TEST_URL, type MembershipWorld } from "../helpers/membership-world";

const DAY = 86_400_000;

describe("P10 payment webhook additions (Postgres + producers)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: MembershipWorld;
  let H!: RouteHandler;

  before(async () => {
    w = await membershipWorld();
    H = (await import("@/app/api/webhook/dodo-payments/route")).POST as RouteHandler;
  });

  after(async () => {
    await w?.teardown();
  });

  async function deliver(type: string, data: unknown, opts: { id?: string; at?: Date } = {}) {
    const s = signedDodo(type, data, opts);
    return w.call(H, null, { method: "POST", path: "/api/webhook/dodo-payments", headers: s.headers, body: s.body });
  }

  const notifications = (userId: bigint, kind: string) =>
    w.db.$queryRawUnsafe<{ dedupeKey: string; runAt: Date; emailStatus: string }[]>(
      `SELECT "dedupeKey", "runAt", "emailStatus"::text AS "emailStatus" FROM notifications WHERE "userId" = $1 AND kind = $2::"NotificationKind"`,
      userId,
      kind,
    );

  it("payment.failed: one PAYMENT_FAILED notification (a redelivery adds none) and entitlement:changed {cause: payment_failed}", async () => {
    const m = await w.member({ status: "on_hold" });
    const paymentId = `pay_fail_${randomUUID().slice(0, 8)}`;
    const data = { payment_id: paymentId, subscription_id: m.subscriptionId, customer: { customer_id: m.customerId, email: m.email }, error_code: "card_declined", total_amount: 499 };
    const emits = w.emits.length;
    const r = await deliver("payment.failed", data);
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const rows = await notifications(m.id, "PAYMENT_FAILED");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.dedupeKey, `payfail:${paymentId}`);
    const emit = w.emits.slice(emits).find((e) => e.targets[0]?.userRef === m.ref);
    assert.equal(emit?.data.cause, "payment_failed");
    assert.equal(emit?.data.paymentFailed, true);
    // A second delivery of the same failure (a new webhook-id, same payment) adds no row.
    const r2 = await deliver("payment.failed", data, { at: new Date(Date.now() + 1_000) });
    assert.equal(r2.res.status, 200);
    assert.equal((await notifications(m.id, "PAYMENT_FAILED")).length, 1);
  });

  it("payment.succeeded clears the stored failure and emits {cause: payment_succeeded}", async () => {
    const m = await w.member();
    await w.db.$executeRawUnsafe(`UPDATE users SET "lastPaymentFailedAt" = (now() AT TIME ZONE 'UTC') - interval '1 day', "lastPaymentFailureReason" = 'card_declined' WHERE id = $1`, m.id);
    const emits = w.emits.length;
    const r = await deliver("payment.succeeded", { payment_id: `pay_ok_${randomUUID().slice(0, 8)}`, subscription_id: m.subscriptionId, customer: { customer_id: m.customerId, email: m.email }, total_amount: 499 });
    assert.equal(r.res.status, 200);
    const row = await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { lastPaymentFailedAt: true, lastPaymentFailureReason: true } });
    assert.equal(row.lastPaymentFailedAt, null);
    assert.equal(row.lastPaymentFailureReason, null);
    assert.ok(w.emits.slice(emits).some((e) => e.targets[0]?.userRef === m.ref && e.data.cause === "payment_succeeded"));
  });

  it("the first trialing snapshot inserts one TRIAL_ENDING row at trialEndsAt − 48 h", async () => {
    const u = await w.makeUser();
    const sub = dodoSubscription({ email: u.email, clerkUserId: u.googleId, trial_period_days: 7, next_billing_date: new Date(Date.now() + 7 * DAY).toISOString() });
    const r = await deliver("subscription.active", sub);
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const row = await w.db.user.findUniqueOrThrow({ where: { id: u.id }, select: { trialEndsAt: true } });
    const rows = await notifications(u.id, "TRIAL_ENDING");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.runAt.toISOString(), new Date(row.trialEndsAt!.getTime() - 48 * 3_600_000).toISOString());
    // A later trialing event (a renewal reminder from the provider) adds none.
    await deliver("subscription.updated", { ...sub, cancel_at_next_billing_date: false }, { at: new Date(Date.now() + 2_000) });
    assert.equal((await notifications(u.id, "TRIAL_ENDING")).length, 1);
  });

  it("subscription.renewed after a pause clears the window; scheduled_change lands and emits {cause: scheduled_change}", async () => {
    const m = await w.member({ plan: "yearly", periodEndDays: 30 });
    const from = new Date(Date.now() - 20 * DAY);
    const until = new Date(Date.now() + 10 * DAY);
    await w.db.$executeRawUnsafe(`UPDATE users SET "pausedFrom" = $2, "pausedUntil" = $3, "lastPausedAt" = $2 WHERE id = $1`, m.id, from, until);
    const sub = { ...w.state.subscriptions.get(m.subscriptionId)!, next_billing_date: new Date(until.getTime() + 365 * DAY).toISOString() };
    const r = await deliver("subscription.renewed", sub);
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const row = await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { pausedFrom: true, pausedUntil: true, lastPausedAt: true } });
    assert.equal(row.pausedFrom, null);
    assert.equal(row.pausedUntil, null);
    assert.ok(row.lastPausedAt, "the year's pause stays used");

    const emits = w.emits.length;
    const switching = { ...sub, scheduled_change: { product_id: w.products.monthly, effective_at: sub.next_billing_date } };
    const r2 = await deliver("subscription.updated", switching, { at: new Date(Date.now() + 1_000) });
    assert.equal(r2.res.status, 200);
    const sw = await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { scheduledPlanKey: true, scheduledChangeAt: true } });
    assert.equal(sw.scheduledPlanKey, "monthly");
    assert.equal(sw.scheduledChangeAt?.toISOString(), sub.next_billing_date);
    assert.ok(w.emits.slice(emits).some((e) => e.targets[0]?.userRef === m.ref && e.data.cause === "scheduled_change"));
  });

  it("an event older than the stored source time changes nothing; a duplicate webhook-id answers duplicate", async () => {
    const m = await w.member();
    const sub = { ...w.state.subscriptions.get(m.subscriptionId)!, cancel_at_next_billing_date: true };
    const old = await deliver("subscription.updated", sub, { at: new Date(Date.now() - 3 * 3_600_000) });
    assert.equal(old.res.status, 200);
    assert.equal((await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { cancelAtPeriodEnd: true } })).cancelAtPeriodEnd, false);
    const id = `msg_${randomUUID()}`;
    const first = await deliver("subscription.updated", sub, { id, at: new Date(Date.now() + 1_000) });
    assert.equal(first.res.status, 200);
    assert.equal((await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { cancelAtPeriodEnd: true } })).cancelAtPeriodEnd, true);
    const again = await deliver("subscription.updated", sub, { id, at: new Date(Date.now() + 1_000) });
    assert.equal(again.res.status, 200);
    assert.equal((again.json as { data: { duplicate: boolean } }).data.duplicate, true);
  });

  it("account-v3 off for the member: no PAYMENT_FAILED row, the failure itself is still recorded (P4)", async () => {
    const m = await w.member({ status: "on_hold" });
    w.setFlag(false);
    try {
      const r = await deliver("payment.failed", { payment_id: `pay_off_${randomUUID().slice(0, 8)}`, subscription_id: m.subscriptionId, customer: { customer_id: m.customerId, email: m.email }, error_code: "card_declined" });
      assert.equal(r.res.status, 200);
      assert.equal((await notifications(m.id, "PAYMENT_FAILED")).length, 0);
      assert.ok((await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { lastPaymentFailedAt: true } })).lastPaymentFailedAt);
    } finally {
      w.setFlag(true);
    }
  });
});
