/**
 * The billing webhook (A8, `POST /api/webhook/billing`; docs/decisions.md "Billing provider", DESIGN "Webhook") on a real
 * Postgres, through the real route (the adapter's Standard Webhooks verification, the `webhook_events` claim, the
 * pipeline lib/billing/webhook-apply.ts, the compare-and-set of entitlement.ts) with the in-memory provider installed as
 * THE provider (test/helpers/membership-world.ts): it signs the deliveries, holds the subscriptions and orders the
 * pipeline reads back, and records every call (cancel, refund) so "exactly once" is countable.
 *
 *   - a valid delivery is applied (row, customer link, trimmed payload, fan-out);
 *   - a bad signature, a stale timestamp, a missing header → 401 before any statement: no `webhook_events` row;
 *   - a duplicate delivery → `{duplicate: true}`, the claim statement only, one write; two concurrent deliveries of the
 *     same id → one apply;
 *   - ordering: an older snapshot after a newer one is `stale`; a late `cancelled` never undoes a newer `active`;
 *   - a full refund of the subscription charge ends it now (once, under the refund's own redelivery); a partial one
 *     keeps access;
 *   - a lifetime order grants lifetime, ends the subscription it replaced and refunds its unused days exactly once (two
 *     concurrent deliveries); a later subscription snapshot is superseded (a live one is cancelled);
 *   - consistency: a forged object naming another member's reference or customer never changes that member;
 *   - reconcile: provider state changed with no webhook → the cron task applies it (subscription and lifetime); the
 *     provider's rate limit stops the run;
 *   - P10 effects: a failed renewal → one PAYMENT_FAILED + `entitlement:changed {payment_failed}`; a paid charge clears
 *     it; the first trialing snapshot → one TRIAL_ENDING; a renewal after a pause clears the window; a scheduled change
 *     lands and emits `{cause: scheduled_change}`; `account-v3` off → no notification, the failure still recorded.
 * Skipped unless TEST_DATABASE_URL is set (a throwaway local Postgres; never Neon).
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { RouteHandler } from "@/lib/api/route";
import type { BillingEvent, OrderSnapshot, SubscriptionSnapshot } from "@/lib/billing/providers/types";
import { orderOf, subscriptionOf } from "../helpers/billing-world";
import { membershipWorld, TEST_URL, type MembershipWorld } from "../helpers/membership-world";
import { installTestDeps, noParams, request } from "../helpers/route-harness";
import { routeStatements } from "../helpers/query-counter";

const DAY = 86_400_000;
const PATH = "/api/webhook/billing";

const subEvent = (snapshot: SubscriptionSnapshot, paymentFailed = false): BillingEvent => ({ kind: "subscription", snapshot, paymentFailed });
const orderEvent = (order: OrderSnapshot): BillingEvent => ({ kind: "order", order });

describe("billing webhook (Postgres + in-memory provider)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: MembershipWorld;
  let H!: RouteHandler;

  before(async () => {
    w = await membershipWorld();
    H = (await import("@/app/api/webhook/billing/route")).POST as RouteHandler;
  });

  after(async () => {
    await w?.teardown();
  });

  async function deliver(type: string, event: BillingEvent, opts: { id?: string; at?: Date } = {}) {
    const s = w.signed(type, event, opts);
    return w.call(H, null, { method: "POST", path: PATH, headers: s.headers, body: s.body });
  }

  /** Deliveries posted at the same time under one set of route seams (the claim and the compare-and-set race). */
  async function deliverTogether(deliveries: { body: string; headers: Record<string, string> }[]) {
    const t = installTestDeps({ env: { ...process.env, ROUTE_VALIDATE_RESPONSES: "1" }, clock: Date.now() });
    try {
      const responses = await Promise.all(deliveries.map((d) => H(request(PATH, { method: "POST", headers: d.headers, body: d.body }), noParams())));
      for (let i = 0; i < t.recorded.afterTasks.length; i++) await t.recorded.afterTasks[i]!();
      return Promise.all(responses.map(async (r) => ({ status: r.status, json: (await r.json()) as { data?: { duplicate: boolean } } })));
    } finally {
      t.restore();
    }
  }

  const userRow = (id: bigint) =>
    w.db.user.findUniqueOrThrow({
      where: { id },
      select: {
        subscriptionId: true,
        subscriptionStatus: true,
        planInterval: true,
        currentPeriodEnd: true,
        cancelAtPeriodEnd: true,
        billingCustomerId: true,
        billingProvider: true,
        providerSubscriptionStatus: true,
        subscriptionSourceAt: true,
        lastPaymentFailedAt: true,
      },
    });
  const eventRows = (eventId: string) =>
    w.db.$queryRawUnsafe<{ provider: string; status: string | null; error: string | null; userId: bigint | null; payload: unknown }[]>(
      `SELECT provider, status, error, "userId", payload FROM webhook_events WHERE "eventId" = $1`,
      eventId,
    );
  const audits = (userId: bigint, action: string) =>
    w.db.$queryRawUnsafe<{ targetId: string | null }[]>(`SELECT "targetId" FROM audit_logs WHERE "actorUserId" = $1 AND action = $2`, userId, action);
  const notifications = (userId: bigint, kind: string) =>
    w.db.$queryRawUnsafe<{ dedupeKey: string; runAt: Date }[]>(
      `SELECT "dedupeKey", "runAt" FROM notifications WHERE "userId" = $1 AND kind = $2::"NotificationKind"`,
      userId,
      kind,
    );
  const callsOf = (method: string, mark = 0) => w.requestsSince(mark).filter((c) => c.method === method).map((c) => c.args);
  const fresh = (subscriptionId: string) => ({ ...w.state.subscriptions.get(subscriptionId)! });
  const entitled = async (id: bigint) => (await w.viewerOf(id)).entitlement.entitled;

  it("a valid delivery is verified, claimed and applied: the row, the customer link, the trimmed payload, the fan-out", async () => {
    const u = await w.makeUser();
    const sub = subscriptionOf({ customerRef: u.ref, trial: null, currentPeriodEnd: new Date(Date.now() + 30 * DAY) });
    const id = `msg_${randomUUID()}`;
    const emits = w.emits.length;
    const r = await deliver("subscription.created", subEvent(sub), { id });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.deepEqual((r.json as { data: unknown }).data, { received: true, duplicate: false });
    const row = await userRow(u.id);
    assert.equal(row.subscriptionId, sub.subscriptionId);
    assert.equal(row.subscriptionStatus, "active");
    assert.equal(row.billingCustomerId, sub.customerId, "the customer is linked on the first match by our reference");
    assert.equal(row.billingProvider, "memory");
    assert.equal(row.providerSubscriptionStatus, "active");
    assert.equal(row.subscriptionSourceAt?.toISOString(), sub.providerTime!.toISOString(), "ordered by the provider object's own time");
    const [event] = await eventRows(id);
    assert.equal(event?.provider, "memory", "webhook_events.provider is the adapter id");
    assert.equal(event?.status, "applied");
    assert.equal(event?.userId, u.id);
    assert.deepEqual(event?.payload, { type: "subscription.created" }, "the adapter's trimmed payload only");
    assert.ok(w.emits.slice(emits).some((e) => e.event === "entitlement:changed" && e.targets[0]?.userRef === u.ref));
    assert.equal(await entitled(u.id), true);
  });

  it("a bad signature, a stale timestamp or a missing header → 401 before any statement; no webhook_events row", async () => {
    const u = await w.makeUser();
    const sub = subscriptionOf({ customerRef: u.ref, trial: null });
    const before = await userRow(u.id);
    const cases: { name: string; make: () => { body: string; headers: Record<string, string>; now?: number } }[] = [
      {
        name: "tampered body",
        make: () => {
          const s = w.signed("subscription.created", subEvent(sub), { id: `msg_bad_${randomUUID()}` });
          return { ...s, body: s.body.replace(`"status":"active"`, `"status":"paused"`) };
        },
      },
      {
        name: "another secret",
        make: () => {
          const s = w.signed("subscription.created", subEvent(sub), { id: `msg_bad_${randomUUID()}` });
          return { ...s, headers: { ...s.headers, "webhook-signature": `v1,${Buffer.alloc(32, 7).toString("base64")}` } };
        },
      },
      {
        name: "stale timestamp",
        make: () => ({ ...w.signed("subscription.created", subEvent(sub), { id: `msg_bad_${randomUUID()}` }), now: Date.now() + 10 * 60_000 }),
      },
      {
        name: "missing signature header",
        make: () => {
          const s = w.signed("subscription.created", subEvent(sub), { id: `msg_bad_${randomUUID()}` });
          const headers = { ...s.headers };
          delete headers["webhook-signature"];
          return { ...s, headers };
        },
      },
    ];
    for (const c of cases) {
      const d = c.make();
      const r = await w.call(H, null, { method: "POST", path: PATH, headers: d.headers, body: d.body, now: d.now });
      assert.equal(r.res.status, 401, `${c.name}: ${JSON.stringify(r.json)}`);
      assert.equal((r.json as { error: { code: string } }).error.code, "unauthorized");
      assert.equal(routeStatements(r.recorded), 0, `${c.name}: no statement before the signature is verified`);
      assert.deepEqual(await eventRows(d.headers["webhook-id"]!), [], `${c.name}: no webhook_events row`);
    }
    assert.deepEqual(await userRow(u.id), before);
  });

  it("a duplicate delivery answers {duplicate: true} with the claim statement only and writes once", async () => {
    const u = await w.makeUser();
    const sub = subscriptionOf({ customerRef: u.ref, trial: null });
    const id = `msg_${randomUUID()}`;
    const emits = w.emits.length;
    const first = await deliver("subscription.created", subEvent(sub), { id });
    assert.equal(first.res.status, 200);
    const written = await userRow(u.id);
    const again = await deliver("subscription.created", subEvent(sub), { id });
    assert.equal(again.res.status, 200);
    assert.deepEqual((again.json as { data: unknown }).data, { received: true, duplicate: true });
    assert.equal(routeStatements(again.recorded), 1, "a duplicate is the claim statement only");
    assert.equal((await eventRows(id)).length, 1);
    assert.deepEqual(await userRow(u.id), written);
    assert.equal(w.emits.slice(emits).filter((e) => e.targets[0]?.userRef === u.ref).length, 1, "one fan-out");
  });

  it("two concurrent deliveries of the same id: one is applied, the other is in flight (503) or a finished duplicate", async () => {
    const u = await w.makeUser();
    const sub = subscriptionOf({ customerRef: u.ref, trial: null });
    const signed = w.signed("subscription.created", subEvent(sub), { id: `msg_${randomUUID()}` });
    const emits = w.emits.length;
    const out = await deliverTogether([signed, signed]);
    const applied = out.filter((o) => o.status === 200 && o.json.data?.duplicate === false);
    const other = out.filter((o) => o !== applied[0]);
    assert.equal(applied.length, 1, JSON.stringify(out));
    assert.ok(other[0]!.status === 503 || other[0]!.json.data?.duplicate === true, JSON.stringify(other));
    assert.equal((await eventRows(signed.headers["webhook-id"]!))[0]?.status, "applied");
    assert.equal((await userRow(u.id)).subscriptionId, sub.subscriptionId);
    assert.equal(w.emits.slice(emits).filter((e) => e.event === "entitlement:changed" && e.targets[0]?.userRef === u.ref).length, 1, "one apply, one fan-out");
  });

  it("out of order: an older snapshot after a newer one is stale; a late `cancelled` never undoes a newer `active`", async () => {
    const u = await w.makeUser();
    const t0 = Date.now() - 10 * 60_000;
    const base = subscriptionOf({ customerRef: u.ref, trial: null, currentPeriodEnd: new Date(Date.now() + 30 * DAY) });
    const newer = { ...base, providerTime: new Date(t0 + 120_000) };
    assert.equal((await deliver("subscription.updated", subEvent(newer))).res.status, 200);
    const stored = await userRow(u.id);
    assert.equal(stored.subscriptionStatus, "active");

    const lateId = `msg_${randomUUID()}`;
    const late = { ...base, status: "cancelled" as const, providerStatus: "canceled", endedAt: new Date(t0), currentPeriodEnd: new Date(t0), providerTime: new Date(t0) };
    const r = await deliver("subscription.canceled", subEvent(late), { id: lateId });
    assert.equal(r.res.status, 200);
    assert.equal((await eventRows(lateId))[0]?.status, "stale");
    const oldCancelId = `msg_${randomUUID()}`;
    await deliver("subscription.updated", subEvent({ ...base, cancelAtPeriodEnd: true, providerTime: new Date(t0 + 60_000) }), { id: oldCancelId });
    assert.equal((await eventRows(oldCancelId))[0]?.status, "stale");
    assert.deepEqual(await userRow(u.id), stored, "nothing older than the stored provider time is written");
    assert.equal(await entitled(u.id), true);

    // The same time again (a redelivery of the newest state under a new id) is not older: applied, nothing changes.
    const sameId = `msg_${randomUUID()}`;
    await deliver("subscription.updated", subEvent(newer), { id: sameId });
    assert.equal((await eventRows(sameId))[0]?.status, "applied");
    assert.deepEqual(await userRow(u.id), stored);
  });

  it("a full refund of the subscription charge ends it now (once, also under the refund event); a partial refund keeps access", async () => {
    const m = await w.member({ plan: "monthly" });
    assert.equal(await entitled(m.id), true);
    const mark = w.state.calls.length;
    w.provider.clock.now = new Date();
    const { refundId } = await w.provider.refund(m.orderId, { amountCents: 500, reason: "customer_request", comment: null });
    const r = await deliver("order.refunded", orderEvent(w.state.orders.get(m.orderId)!));
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.deepEqual(callsOf("cancelNow", mark), [[m.subscriptionId]], "the subscription is ended at the provider");
    const row = await userRow(m.id);
    assert.equal(row.subscriptionStatus, "cancelled");
    assert.equal(await entitled(m.id), false, "access ends now");
    assert.deepEqual((await audits(m.id, "billing.refund")).map((a) => a.targetId), [m.orderId]);
    // The refund's own event (a redelivery of the same fact): the order is read back; the effect is claimed already.
    const refund = w.state.refunds.find((x) => x.refundId === refundId)!;
    const r2 = await deliver("refund.created", { kind: "refund", refund });
    assert.equal(r2.res.status, 200, JSON.stringify(r2.json));
    assert.equal(callsOf("cancelNow", mark).length, 1, "ended once");
    const [effect] = await eventRows(`effect:refund-revoke:${m.orderId}`);
    assert.deepEqual([effect?.provider, effect?.status], ["effect", "applied"]);

    const y = await w.member({ plan: "yearly" });
    w.provider.clock.now = new Date();
    await w.provider.refund(y.orderId, { amountCents: 1000, reason: "customer_request", comment: null });
    const partial = await deliver("order.updated", orderEvent(w.state.orders.get(y.orderId)!));
    assert.equal(partial.res.status, 200);
    assert.equal((await userRow(y.id)).subscriptionStatus, "active");
    assert.equal(await entitled(y.id), true, "a partial refund keeps access");
    assert.deepEqual((await audits(y.id, "billing.refund")).map((a) => a.targetId), [y.orderId]);
  });

  it("a lifetime order grants lifetime, ends the replaced subscription and refunds its unused days; a later subscription is superseded", async () => {
    // Period: 10 days used of 30 → 19 whole days left → floor(500 × 19 / 30) = 316 cents back.
    const m = await w.member({ plan: "monthly", periodEndDays: 20 });
    const mark = w.state.calls.length;
    const order = orderOf({ customerId: m.customerId, customerRef: m.ref, providerTime: new Date() });
    w.state.orders.set(order.orderId, order);
    const r = await deliver("order.paid", orderEvent(order));
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const row = await userRow(m.id);
    assert.deepEqual(
      [row.planInterval, row.subscriptionId, row.subscriptionStatus, row.currentPeriodEnd, row.cancelAtPeriodEnd],
      ["lifetime", order.orderId, "active", null, false],
    );
    assert.equal(await entitled(m.id), true);
    assert.deepEqual(callsOf("cancelNow", mark), [[m.subscriptionId]], "the replaced subscription never charges again");
    const refunds = callsOf("refund", mark);
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0]![0], m.orderId, "the subscription's latest paid charge");
    assert.equal((refunds[0]![1] as { amountCents: number }).amountCents, 316);
    assert.equal((await audits(m.id, "billing.lifetime_upgrade")).length, 2, "the cancel and the refund");
    assert.equal((await eventRows(`effect:lifetime-cancel:${m.subscriptionId}`))[0]?.status, "applied");
    assert.equal((await eventRows(`effect:lifetime-refund:${m.subscriptionId}`))[0]?.status, "applied");

    // The replaced subscription's own (newer) event: superseded, the lifetime row stays.
    const endedId = `msg_${randomUUID()}`;
    await deliver("subscription.canceled", subEvent(fresh(m.subscriptionId)), { id: endedId });
    const ended = (await eventRows(endedId))[0];
    assert.deepEqual([ended?.status, ended?.error], ["ignored", "superseded_by_lifetime"]);
    assert.equal((await userRow(m.id)).subscriptionId, order.orderId);

    // A second, live subscription of the same customer: superseded and cancelled now (it would charge again).
    const live = subscriptionOf({ customerId: m.customerId, customerRef: m.ref, trial: null, currentPeriodEnd: new Date(Date.now() + 30 * DAY) });
    w.state.subscriptions.set(live.subscriptionId, live);
    await deliver("subscription.active", subEvent(live));
    assert.deepEqual(callsOf("cancelNow", mark), [[m.subscriptionId], [live.subscriptionId]]);
    const still = await userRow(m.id);
    assert.deepEqual([still.planInterval, still.subscriptionId, still.subscriptionStatus], ["lifetime", order.orderId, "active"]);
    assert.equal(callsOf("refund", mark).length, 1, "no further refund");
  });

  it("the lifetime upgrade runs once under two concurrent deliveries of the same paid order (effect claim)", async () => {
    const m = await w.member({ plan: "yearly", periodEndDays: 200, createdDaysAgo: 165 });
    const mark = w.state.calls.length;
    const order = orderOf({ customerId: m.customerId, customerRef: m.ref, providerTime: new Date() });
    w.state.orders.set(order.orderId, order);
    const deliveries = [
      w.signed("order.created", orderEvent(order), { id: `msg_${randomUUID()}` }),
      w.signed("order.paid", orderEvent(order), { id: `msg_${randomUUID()}` }),
    ];
    const out = await deliverTogether(deliveries);
    // M1: the delivery that met the other's effect in flight answers 503 (never 200): the provider retries it.
    for (const o of out) assert.ok(o.status === 200 || o.status === 503, JSON.stringify(o));
    for (const [i, o] of out.entries()) {
      if (o.status !== 503) continue;
      const retry = await w.call(H, null, { method: "POST", path: PATH, headers: deliveries[i]!.headers, body: deliveries[i]!.body });
      assert.equal(retry.res.status, 200, JSON.stringify(retry.json));
    }
    assert.equal((await userRow(m.id)).planInterval, "lifetime");
    assert.deepEqual(callsOf("cancelNow", mark), [[m.subscriptionId]], "cancelled once");
    assert.equal(callsOf("refund", mark).length, 1, "refunded once");
    assert.equal((await audits(m.id, "billing.lifetime_upgrade")).length, 2);
  });

  // SOURCE (open, reported by D2): the retry re-applies the lifetime order, which now changes nothing (`changed: false`),
  // so webhook-apply.ts never reaches endReplacedSubscription again: the replaced subscription stays live and renews.
  // The pipeline re-runs an `error` effect claim of a lifetime order the row already holds.
  it("a lifetime upgrade whose provider call failed is completed by the provider's retry of the delivery", async () => {
    const m = await w.member({ plan: "monthly", periodEndDays: 20 });
    const mark = w.state.calls.length;
    const order = orderOf({ customerId: m.customerId, customerRef: m.ref, providerTime: new Date() });
    w.state.orders.set(order.orderId, order);
    const id = `msg_${randomUUID()}`;
    w.provider.failNext("cancelNow", "unavailable", 1);
    const first = await deliver("order.paid", orderEvent(order), { id });
    assert.equal(first.res.status, 500, "the effect failed: the provider retries the delivery");
    assert.equal((await eventRows(`effect:lifetime-cancel:${m.subscriptionId}`))[0]?.status, "error");
    const retry = await deliver("order.paid", orderEvent(order), { id });
    assert.equal(retry.res.status, 200, JSON.stringify(retry.json));
    assert.equal((await userRow(m.id)).planInterval, "lifetime");
    assert.equal(w.state.subscriptions.get(m.subscriptionId)!.status, "cancelled", "the replaced subscription is ended at the provider");
    assert.equal(callsOf("refund", mark).length, 1, "its unused days are refunded once");
  });

  it("M1: a delivery whose first attempt is unfinished inside the lease answers 503 (retried), and after the lease it is processed", async () => {
    const u = await w.makeUser();
    const sub = subscriptionOf({ customerRef: u.ref, trial: null });
    const id = `msg_${randomUUID()}`;
    // A first attempt that claimed the delivery and was killed (no outcome).
    await w.db.$executeRawUnsafe(`INSERT INTO webhook_events (provider, "eventId", type, "receivedAt") VALUES ('memory', $1, 'subscription.created', (now() AT TIME ZONE 'UTC'))`, id);
    const r = await deliver("subscription.created", subEvent(sub), { id });
    assert.equal(r.res.status, 503, JSON.stringify(r.json));
    assert.equal(r.res.headers.get("retry-after"), "30");
    assert.equal((await eventRows(id))[0]?.status, null, "the claim is left alone");
    assert.equal((await userRow(u.id)).subscriptionId, null);
    // The lease (30 s) runs out: the provider's next retry is processed.
    await w.db.$executeRawUnsafe(`UPDATE webhook_events SET "receivedAt" = "receivedAt" - interval '31 seconds' WHERE provider = 'memory' AND "eventId" = $1`, id);
    const retry = await deliver("subscription.created", subEvent(sub), { id });
    assert.equal(retry.res.status, 200, JSON.stringify(retry.json));
    assert.deepEqual((retry.json as { data: unknown }).data, { received: true, duplicate: false });
    assert.equal((await userRow(u.id)).subscriptionId, sub.subscriptionId);
  });

  it("M2 (review R1): a refund that failed after the cancel landed is made by the retry, once, with its audit rows", async () => {
    const m = await w.member({ plan: "monthly", periodEndDays: 20 });
    const mark = w.state.calls.length;
    const order = orderOf({ customerId: m.customerId, customerRef: m.ref, providerTime: new Date() });
    w.state.orders.set(order.orderId, order);
    const id = `msg_${randomUUID()}`;
    w.provider.failNext("refund", "unavailable", 1);
    const first = await deliver("order.paid", orderEvent(order), { id });
    assert.equal(first.res.status, 500);
    assert.equal(w.state.subscriptions.get(m.subscriptionId)!.status, "cancelled");
    assert.equal((await audits(m.id, "billing.lifetime_upgrade_refund_failed")).length, 1);
    const retry = await deliver("order.paid", orderEvent(order), { id });
    assert.equal(retry.res.status, 200, JSON.stringify(retry.json));
    await deliver("order.updated", orderEvent(order));
    assert.equal(callsOf("cancelNow", mark).length, 1, "cancelled once");
    assert.equal(w.state.refunds.filter((r) => r.orderId === m.orderId).length, 1, "refunded once");
    assert.equal((await audits(m.id, "billing.lifetime_upgrade")).length, 2, "the cancel and the refund");
  });

  it("M3b: the lifetime grant clears a pause window and drops its queued edge jobs", async () => {
    const { pauseEdgeJobSql } = await import("@/lib/notify/jobs.server");
    const m = await w.member({ plan: "monthly", periodEndDays: 5 });
    const from = new Date(Date.now() + 5 * DAY);
    const until = new Date(Date.now() + 35 * DAY);
    await w.db.$executeRawUnsafe(`UPDATE users SET "pausedFrom" = $2, "pausedUntil" = $3, "lastPausedAt" = now() WHERE id = $1`, m.id, from, until);
    await w.db.$executeRaw(pauseEdgeJobSql(m.id, "start", from));
    await w.db.$executeRaw(pauseEdgeJobSql(m.id, "end", until));
    const jobs = () => w.db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM jobs WHERE "userId" = $1 AND kind = 'MEMBERSHIP_PAUSE_EDGE' AND status = 'QUEUED'`, m.id);
    assert.equal(Number((await jobs())[0]!.n), 2);
    const order = orderOf({ customerId: m.customerId, customerRef: m.ref, providerTime: new Date() });
    w.state.orders.set(order.orderId, order);
    assert.equal((await deliver("order.paid", orderEvent(order))).res.status, 200);
    const row = await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { pausedFrom: true, pausedUntil: true, planInterval: true } });
    assert.deepEqual([row.planInterval, row.pausedFrom, row.pausedUntil], ["lifetime", null, null]);
    assert.equal(Number((await jobs())[0]!.n), 0);
  });

  it("L4: a paid lifetime order with a zero total grants nothing (its own outcome)", async () => {
    const u = await w.makeUser();
    const id = `msg_${randomUUID()}`;
    const order = orderOf({ customerRef: u.ref, totalCents: 0, netCents: 0, refundableCents: 0, providerTime: new Date() });
    const r = await deliver("order.paid", orderEvent(order), { id });
    assert.equal(r.res.status, 200);
    const ev = (await eventRows(id))[0];
    assert.deepEqual([ev?.status, ev?.error], ["ignored", "zero_amount"]);
    assert.equal(await entitled(u.id), false);
  });

  it("consistency: an object naming another member's reference or customer never changes that member", async () => {
    const victim = await w.member({ plan: "monthly" });
    const stored = await userRow(victim.id);
    // Our reference with a customer that is not the member's: unmatched.
    const crossedId = `msg_${randomUUID()}`;
    const crossed = subscriptionOf({ customerRef: victim.ref, customerId: "cus_int_forged", status: "cancelled", trial: null, endedAt: new Date(), currentPeriodEnd: new Date() });
    assert.equal((await deliver("subscription.canceled", subEvent(crossed), { id: crossedId })).res.status, 200);
    assert.equal((await eventRows(crossedId))[0]?.status, "unmatched");
    // A lifetime order for our reference under another customer: no lifetime for anyone.
    const orderId = `msg_${randomUUID()}`;
    await deliver("order.paid", orderEvent(orderOf({ customerRef: victim.ref, customerId: "cus_int_forged" })), { id: orderId });
    assert.equal((await eventRows(orderId))[0]?.status, "unmatched");
    // The member's own customer carried under another member's reference: the victim is never the one written.
    const other = await w.makeUser();
    const stolen = subscriptionOf({ customerRef: other.ref, customerId: victim.customerId, status: "cancelled", trial: null, endedAt: new Date(), currentPeriodEnd: new Date() });
    await deliver("subscription.canceled", subEvent(stolen));
    assert.deepEqual(await userRow(victim.id), stored, "the victim's row is untouched");
    assert.equal(await entitled(victim.id), true);
    const otherRow = await userRow(other.id);
    assert.notEqual(otherRow.billingCustomerId, victim.customerId, "another member's customer is never linked");
    assert.equal(await entitled(other.id), false);
  });

  // SOURCE (open, reported by D2): pickSnapshotUser accepts the reference's member when its row has no customer yet, so
  // the compare-and-set tries to link a customer another row holds; the unique index refuses it (nothing is written)
  // but the route answers 500 and the provider retries the delivery until it gives up on the endpoint.
  it("an object whose reference and customer belong to two different members is unmatched, not a retried 500", async () => {
    const victim = await w.member({ plan: "monthly" });
    const other = await w.makeUser();
    const id = `msg_${randomUUID()}`;
    const r = await deliver("subscription.updated", subEvent(subscriptionOf({ customerRef: other.ref, customerId: victim.customerId, trial: null })), { id });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.equal((await eventRows(id))[0]?.status, "unmatched");
  });

  it("reconcile repairs a missed webhook (subscription and lifetime); the provider's rate limit stops the run", async () => {
    const { createMembershipReconcile } = await import("@/lib/cron/tasks/membership-reconcile");
    const ctx = () => ({ now: new Date(), clock: () => Date.now(), sleep: async () => undefined, after: (fn: () => unknown) => void fn(), deadlineMs: Date.now() + 60_000 });

    // The member cancelled at the provider's portal; the webhook never arrived.
    const m = await w.member({ plan: "monthly" });
    w.provider.clock.now = new Date();
    await w.provider.scheduleCancel(m.subscriptionId, { reason: null, comment: null });
    assert.equal((await userRow(m.id)).cancelAtPeriodEnd, false, "no webhook: the row is behind");
    // A lifetime purchase refunded at the provider without a webhook.
    const l = await w.member({ plan: "monthly" });
    const order = orderOf({ customerId: l.customerId, customerRef: l.ref, providerTime: new Date() });
    w.state.orders.set(order.orderId, order);
    await deliver("order.paid", orderEvent(order));
    assert.equal((await userRow(l.id)).planInterval, "lifetime");
    w.provider.clock.now = new Date(Date.now() + 1_000);
    await w.provider.refund(order.orderId, { amountCents: 20000, reason: "customer_request", comment: null });

    const synced: bigint[] = [];
    const task = createMembershipReconcile({
      // Only this test's rows (the shared database holds other members the provider does not know); the provider read
      // and the apply are the production ones.
      listCandidates: async () => [
        { id: m.id, subscriptionId: m.subscriptionId, planInterval: "month" },
        { id: l.id, subscriptionId: order.orderId, planInterval: "lifetime" },
      ],
      syncClaims: async (id) => void synced.push(id),
      reenqueuePurges: async () => 0,
      markChecked: async () => undefined,
    });
    const result = await task.run(ctx());
    assert.deepEqual(result.detail, { checked: 2, changed: 2, unchanged: 0, stale: 0, unmatched: 0, failed: 0, skipped: 0, purges: 0 });
    assert.deepEqual(synced.sort(), [m.id, l.id].sort());
    const row = await userRow(m.id);
    assert.equal(row.cancelAtPeriodEnd, true);
    assert.equal(row.subscriptionSourceAt?.toISOString(), w.state.subscriptions.get(m.subscriptionId)!.providerTime!.toISOString(), "the provider's own time");
    assert.equal((await userRow(l.id)).subscriptionStatus, "cancelled", "the refunded lifetime is revoked");
    assert.equal(await entitled(l.id), false);

    // The provider's rate limit: the run stops taking users (the rest wait for tomorrow).
    const many = await Promise.all(Array.from({ length: 7 }, () => w.member()));
    const mark = w.state.calls.length;
    w.provider.failNext("retrieveSubscription", "rate_limited", 1);
    const limited = createMembershipReconcile({
      listCandidates: async () => many.map((x) => ({ id: x.id, subscriptionId: x.subscriptionId, planInterval: "month" })),
      syncClaims: async () => undefined,
      reenqueuePurges: async () => 0,
      markChecked: async () => undefined,
    });
    const out = (await limited.run(ctx())).detail as { rateLimited: number; failed: number; skipped: number; checked: number };
    assert.equal(out.rateLimited, 1);
    assert.equal(out.failed, 1);
    assert.ok(out.skipped >= 1, `skipped ${out.skipped}`);
    assert.equal(out.checked + out.skipped, 7);
    assert.equal(callsOf("retrieveSubscription", mark).length, out.checked, "no read after the rate limit");
  });

  it("a failed renewal: one PAYMENT_FAILED (a redelivery adds none) and entitlement:changed {cause: payment_failed}", async () => {
    const m = await w.member({ status: "past_due" });
    const id = `msg_${randomUUID()}`;
    const emits = w.emits.length;
    const snapshot = { ...fresh(m.subscriptionId), providerTime: new Date() };
    const r = await deliver("subscription.past_due", subEvent(snapshot, true), { id });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const rows = await notifications(m.id, "PAYMENT_FAILED");
    assert.deepEqual(rows.map((x) => x.dedupeKey), [`payfail:${id}`]);
    const emit = w.emits.slice(emits).find((e) => e.targets[0]?.userRef === m.ref && e.data.cause === "payment_failed");
    assert.equal(emit?.data.paymentFailed, true);
    assert.ok((await userRow(m.id)).lastPaymentFailedAt);
    const again = await deliver("subscription.past_due", subEvent(snapshot, true), { id });
    assert.equal((again.json as { data: { duplicate: boolean } }).data.duplicate, true);
    assert.equal((await notifications(m.id, "PAYMENT_FAILED")).length, 1);
  });

  it("a paid renewal charge clears the stored failure and emits {cause: payment_succeeded}", async () => {
    const m = await w.member();
    await w.db.$executeRawUnsafe(`UPDATE users SET "lastPaymentFailedAt" = (now() AT TIME ZONE 'UTC') - interval '1 day', "lastPaymentFailureReason" = 'card_declined' WHERE id = $1`, m.id);
    const emits = w.emits.length;
    const charge = orderOf({ productId: w.products.monthly, customerId: m.customerId, customerRef: m.ref, subscriptionId: m.subscriptionId, providerTime: new Date() });
    const r = await deliver("order.paid", orderEvent(charge));
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const row = await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { lastPaymentFailedAt: true, lastPaymentFailureReason: true } });
    assert.deepEqual(row, { lastPaymentFailedAt: null, lastPaymentFailureReason: null });
    assert.ok(w.emits.slice(emits).some((e) => e.targets[0]?.userRef === m.ref && e.data.cause === "payment_succeeded"));
  });

  it("the first trialing snapshot inserts one TRIAL_ENDING row at trialEndsAt − 48 h; a later trialing event adds none", async () => {
    const u = await w.makeUser();
    const sub = subscriptionOf({ customerRef: u.ref });
    assert.equal((await deliver("subscription.created", subEvent(sub))).res.status, 200);
    const row = await w.db.user.findUniqueOrThrow({ where: { id: u.id }, select: { trialEndsAt: true } });
    assert.equal(row.trialEndsAt?.toISOString(), sub.trial!.end.toISOString());
    const rows = await notifications(u.id, "TRIAL_ENDING");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.runAt.toISOString(), new Date(row.trialEndsAt!.getTime() - 48 * 3_600_000).toISOString());
    await deliver("subscription.updated", subEvent({ ...sub, providerTime: new Date(Date.now() + 2_000) }));
    assert.equal((await notifications(u.id, "TRIAL_ENDING")).length, 1);
  });

  it("a renewal after a pause clears the window; a scheduled change lands and emits {cause: scheduled_change}", async () => {
    const m = await w.member({ plan: "yearly", periodEndDays: 30 });
    const from = new Date(Date.now() - 20 * DAY);
    const until = new Date(Date.now() + 10 * DAY);
    await w.db.$executeRawUnsafe(`UPDATE users SET "pausedFrom" = $2, "pausedUntil" = $3, "lastPausedAt" = $2 WHERE id = $1`, m.id, from, until);
    const renewed = { ...fresh(m.subscriptionId), currentPeriodEnd: new Date(until.getTime() + 365 * DAY), providerTime: new Date() };
    const r = await deliver("subscription.updated", subEvent(renewed));
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const row = await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { pausedFrom: true, pausedUntil: true, lastPausedAt: true } });
    assert.deepEqual([row.pausedFrom, row.pausedUntil], [null, null]);
    assert.ok(row.lastPausedAt, "the year's pause stays used");

    const emits = w.emits.length;
    const switching = { ...renewed, scheduledChange: { productId: w.products.monthly, effectiveAt: renewed.currentPeriodEnd }, providerTime: new Date(Date.now() + 1_000) };
    assert.equal((await deliver("subscription.updated", subEvent(switching))).res.status, 200);
    const sw = await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { scheduledPlanKey: true, scheduledChangeAt: true } });
    assert.equal(sw.scheduledPlanKey, "monthly");
    assert.equal(sw.scheduledChangeAt?.toISOString(), renewed.currentPeriodEnd.toISOString());
    assert.ok(w.emits.slice(emits).some((e) => e.targets[0]?.userRef === m.ref && e.data.cause === "scheduled_change"));
  });

  it("account-v3 off for the member: no PAYMENT_FAILED row; the failure itself is still recorded (P4)", async () => {
    const m = await w.member({ status: "past_due" });
    w.setFlag(false);
    try {
      const r = await deliver("subscription.past_due", subEvent({ ...fresh(m.subscriptionId), providerTime: new Date() }, true));
      assert.equal(r.res.status, 200);
      assert.equal((await notifications(m.id, "PAYMENT_FAILED")).length, 0);
      assert.ok((await userRow(m.id)).lastPaymentFailedAt);
    } finally {
      w.setFlag(true);
    }
  });
});
