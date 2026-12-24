/**
 * The membership reads and the provider-backed billing routes (phase-10 plan §7.1 BIL-3/4/5/14/15, the portal alias,
 * DEV-1; §12.2 `billing-refresh.test.ts`, `billing-details.test.ts`) on a real Postgres, with the provider reached
 * through the real registry seam with the in-memory adapter installed (test/helpers/membership-world.ts). Members'
 * billing rows are written by the compare-and-set from subscriptions the provider holds too.
 *
 *   - BIL-3 is DB only: the provider records ZERO calls (the spy), and the ETag answers 304;
 *   - BIL-15 applies the provider object with its own time; an OLDER provider object time than the stored source time
 *     changes nothing (compare-and-set); a provider outage answers 502 `{kind:"refresh"}` with the stored view;
 *   - BIL-4: card + invoices from the provider; a provider delay past 4 s → 200 `degraded: true`;
 *   - BIL-5: the member's own invoice is a 302 to the provider's invoice URL (`private, no-store`); another customer's
 *     order → 404;
 *   - BIL-14 + the alias: a portal session URL / a 302 to it; no customer → 404 `no_customer` / 302 to the pricing
 *     page's explained notice (`?portal=unavailable`, tester F1), for the legacy handler too;
 *   - `account-v3` off → BIL-3 404, and the legacy alias is today's handler;
 *   - DEV-1 puts the caller's row into past_due / paused / switching / expired through the product's writers.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { BillingDetails, MembershipView } from "@repo/contracts/http/billing";
import { ok } from "@repo/contracts/http/envelope";
import type { RouteHandler } from "@/lib/api/route";
import { BillingProviderError } from "@/lib/billing/providers/types";
import { membershipWorld, TEST_URL, type MembershipWorld } from "../helpers/membership-world";

describe("P10 membership reads and provider routes (Postgres + in-memory provider)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: MembershipWorld;
  const H: Record<string, RouteHandler> = {};

  before(async () => {
    w = await membershipWorld();
    H.membership = (await import("@/app/api/billing/membership/route")).GET as RouteHandler;
    H.details = (await import("@/app/api/billing/details/route")).GET as RouteHandler;
    H.invoice = (await import("@/app/api/billing/invoices/[paymentId]/route")).GET as RouteHandler;
    H.portal = (await import("@/app/api/billing/portal/route")).POST as RouteHandler;
    H.alias = (await import("@/app/api/customer-portal/route")).GET as unknown as RouteHandler;
    H.refresh = (await import("@/app/api/billing/refresh/route")).POST as RouteHandler;
    H.card = (await import("@/app/api/subscription/payment-method/route")).POST as RouteHandler;
  });

  after(async () => {
    await w?.teardown();
  });

  it("BIL-3: the view comes from the database only — no request reaches the provider — and answers 304 on its ETag", async () => {
    const m = await w.member({ plan: "monthly", periodEndDays: 20 });
    const viewer = await w.viewerOf(m.id);
    const mark = w.state.calls.length;
    const r = await w.call(H.membership!, viewer, { path: "/api/billing/membership" });
    assert.equal(r.res.status, 200);
    const view = ok(MembershipView).parse(r.json).data;
    assert.equal(view.state, "active");
    assert.equal(view.plan.key, "monthly");
    assert.deepEqual(view.actions.switchTo, ["yearly"]);
    assert.equal(view.actions.pause, true);
    assert.equal(view.freshness.source, "db");
    const etag = r.res.headers.get("etag");
    assert.ok(etag, "private-etag");
    assert.match(r.res.headers.get("cache-control") ?? "", /private/);
    const again = await w.call(H.membership!, viewer, { path: "/api/billing/membership", headers: { "if-none-match": etag } });
    assert.equal(again.res.status, 304);
    assert.deepEqual(w.requestsSince(mark), [], "BIL-3 made no provider request");
  });

  it("BIL-3: 404 while account-v3 is off for the viewer", async () => {
    const m = await w.member();
    w.setFlag(false);
    try {
      const r = await w.call(H.membership!, await w.viewerOf(m.id), { path: "/api/billing/membership" });
      assert.equal(r.res.status, 404);
    } finally {
      w.setFlag(true);
    }
  });

  it("BIL-15: the provider object is applied with its own time; an older object time changes nothing (compare-and-set)", async () => {
    const m = await w.member({ plan: "monthly" });
    // The provider moved on (the member cancelled at the provider's portal): a newer object time → applied.
    w.provider.clock.now = new Date();
    await w.provider.scheduleCancel(m.subscriptionId, { reason: null, comment: null });
    const r1 = await w.call(H.refresh!, await w.viewerOf(m.id), { method: "POST", path: "/api/billing/refresh", body: {} });
    assert.equal(r1.res.status, 200, JSON.stringify(r1.json));
    const d1 = (r1.json as { data: { membership: { state: string }; refreshed: boolean } }).data;
    assert.equal(d1.refreshed, true);
    assert.equal(d1.membership.state, "cancelling");
    assert.ok(w.emits.some((e) => e.event === "entitlement:changed" && e.targets[0]?.userRef === m.ref), "the write fanned out");
    // An older provider object (an out-of-order read) must not roll the row back.
    const sub = w.state.subscriptions.get(m.subscriptionId)!;
    w.state.subscriptions.set(m.subscriptionId, { ...sub, cancelAtPeriodEnd: false, providerTime: new Date(Date.now() - 3_600_000) });
    const r2 = await w.call(H.refresh!, await w.viewerOf(m.id), { method: "POST", path: "/api/billing/refresh", body: {} });
    assert.equal(r2.res.status, 200);
    assert.equal((r2.json as { data: { membership: { state: string } } }).data.membership.state, "cancelling");
    const row = await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { cancelAtPeriodEnd: true } });
    assert.equal(row.cancelAtPeriodEnd, true);
  });

  it("BIL-15: a provider outage answers 502 {kind: refresh} with the stored view", async () => {
    const m = await w.member();
    w.provider.failNext("retrieveSubscription", "unavailable", 4);
    try {
      const r = await w.call(H.refresh!, await w.viewerOf(m.id), { method: "POST", path: "/api/billing/refresh", body: {} });
      assert.equal(r.res.status, 502);
      const err = (r.json as { error: { code: string; details: { kind: string; membership: { state: string } } } }).error;
      assert.equal(err.code, "upstream_unavailable");
      assert.equal(err.details.kind, "refresh");
      assert.equal(err.details.membership.state, "active");
    } finally {
      w.provider.failNext("retrieveSubscription", "unavailable", 0);
    }
  });

  it("BIL-4: the card and the payments come from the provider; a delay past 4 s answers 200 degraded", async () => {
    const m = await w.member({ plan: "yearly" });
    const r = await w.call(H.details!, await w.viewerOf(m.id), { path: "/api/billing/details" });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const d = ok(BillingDetails).parse(r.json).data;
    assert.equal(d.degraded, false);
    assert.deepEqual(d.card && { last4: d.card.last4, network: d.card.network, declined: d.card.declined }, { last4: "4242", network: "visa", declined: false });
    assert.equal(d.invoices.length, 1);
    assert.equal(d.invoices[0]!.description, "Coaching · yearly");
    assert.equal(d.invoices[0]!.status, "paid");

    const slow = await w.member();
    // The provider answers this customer's card read after 4.6 s, or gives up when the caller's deadline aborts it.
    const listPaymentMethods = w.provider.listPaymentMethods;
    w.provider.listPaymentMethods = (customerId, options) =>
      customerId !== slow.customerId
        ? listPaymentMethods(customerId, options)
        : new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve([]), 4_600);
            options?.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new BillingProviderError("deadline", "timeout"));
            });
          });
    try {
      const t0 = Date.now();
      const r2 = await w.call(H.details!, await w.viewerOf(slow.id), { path: "/api/billing/details" });
      assert.equal(r2.res.status, 200);
      const d2 = ok(BillingDetails).parse(r2.json).data;
      assert.deepEqual(d2, { card: null, invoices: [], degraded: true });
      assert.ok(Date.now() - t0 < 6_000, "gave up after about 4 s");
      assert.ok(w.events.some((e) => e.event === "billing_degraded" && e.who === slow.ref));
    } finally {
      w.provider.listPaymentMethods = listPaymentMethods;
    }
  });

  it("BIL-5: the member's own invoice is a private 302 to the provider's invoice URL; another customer's order is 404", async () => {
    const a = await w.member();
    const b = await w.member();
    const r = await w.call(H.invoice!, await w.viewerOf(a.id), { path: `/api/billing/invoices/${a.orderId}`, params: { paymentId: a.orderId } });
    assert.equal(r.res.status, 302);
    assert.equal(r.res.headers.get("location"), `https://pay.memory.invalid/invoice/${a.orderId}`);
    assert.equal(r.res.headers.get("cache-control"), "private, no-store");
    const mark = w.state.calls.length;
    const other = await w.call(H.invoice!, await w.viewerOf(a.id), { path: `/api/billing/invoices/${b.orderId}`, params: { paymentId: b.orderId } });
    assert.equal(other.res.status, 404);
    assert.deepEqual(w.requestsSince(mark).map((c) => c.method), ["retrieveOrder"], "no invoice URL for another customer's order");
  });

  it("BIL-5: an invoice the provider has not generated yet answers a retryable 503 (Retry-After), not a 502", async () => {
    const a = await w.member();
    const original = w.provider.invoiceUrl;
    try {
      for (const kind of ["not_found", "bad_response"] as const) {
        w.provider.invoiceUrl = async () => {
          throw new BillingProviderError("invoice not generated yet", kind);
        };
        const r = await w.call(H.invoice!, await w.viewerOf(a.id), { path: `/api/billing/invoices/${a.orderId}`, params: { paymentId: a.orderId } });
        assert.equal(r.res.status, 503, kind);
        assert.ok(Number(r.res.headers.get("retry-after")) > 0, `${kind}: Retry-After`);
        assert.equal((r.json as { error: { code: string; details?: { reason?: string } } }).error.details?.reason, "invoice_pending", kind);
      }
      // A provider outage stays a 502.
      w.provider.invoiceUrl = async () => {
        throw new BillingProviderError("down", "unavailable");
      };
      const down = await w.call(H.invoice!, await w.viewerOf(a.id), { path: `/api/billing/invoices/${a.orderId}`, params: { paymentId: a.orderId } });
      assert.equal(down.res.status, 502);
    } finally {
      w.provider.invoiceUrl = original;
    }
  });

  it("reconcile (§7.7): a stale row (refreshed > 24 h ago) is re-read through the seam and applied by the compare-and-set", async () => {
    const m = await w.member({ plan: "monthly" });
    await w.db.$executeRawUnsafe(`UPDATE users SET "subscriptionUpdatedAt" = (now() AT TIME ZONE 'UTC') - interval '3 days' WHERE id = $1`, m.id);
    const candidates = await w.db.$queryRawUnsafe<{ id: bigint }[]>(
      (await import("@/lib/cron/tasks/membership-reconcile")).RECONCILE_CANDIDATES_SQL.replace("LIMIT $1", "LIMIT 100000"),
    );
    assert.ok(candidates.some((c) => c.id === m.id), "the stale row is a candidate (users_billing_reconcile_idx query)");
    // The provider moved on without a webhook reaching us: the member cancelled at the provider.
    w.provider.clock.now = new Date();
    await w.provider.scheduleCancel(m.subscriptionId, { reason: null, comment: null });
    const sub = w.state.subscriptions.get(m.subscriptionId)!;
    const { createMembershipReconcile } = await import("@/lib/cron/tasks/membership-reconcile");
    const synced: bigint[] = [];
    const afterFns: (() => unknown)[] = [];
    const task = createMembershipReconcile({
      // Only this test's row (the shared database holds other members the provider does not know); the provider read and
      // the apply are the production ones.
      listCandidates: async () => [{ id: m.id, subscriptionId: m.subscriptionId, planInterval: "month" }],
      syncClaims: async (id) => void synced.push(id),
      reenqueuePurges: async () => 0,
    });
    const now = Date.now();
    const result = await task.run({ now: new Date(now), clock: () => Date.now(), sleep: async () => undefined, after: (fn) => void afterFns.push(fn), deadlineMs: now + 60_000 });
    assert.deepEqual(result.detail, { checked: 1, changed: 1, unchanged: 0, stale: 0, unmatched: 0, failed: 0, skipped: 0, purges: 0 });
    for (const fn of afterFns) await fn();
    assert.deepEqual(synced, [m.id]);
    const row = await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: { cancelAtPeriodEnd: true, subscriptionSourceAt: true } });
    assert.equal(row.cancelAtPeriodEnd, true);
    assert.equal(row.subscriptionSourceAt?.toISOString(), sub.providerTime!.toISOString(), "the provider's own time is the source time");
    // Run again: nothing newer at the provider → unchanged.
    const again = await task.run({ now: new Date(), clock: () => Date.now(), sleep: async () => undefined, after: () => undefined, deadlineMs: Date.now() + 60_000 });
    assert.equal((again.detail as { unchanged: number }).unchanged, 1);
  });

  // verify-2 C3: a read that changed nothing used to leave the row's place in the queue, so the same oldest rows were
  // re-read every day and the rest (P1's "period ended an hour ago" heal rows among them) starved behind them.
  it("reconcile: an unchanged re-read stamps billingCheckedAt and leaves the queue; a heal row behind it comes next", async () => {
    const quiet = await w.member({ plan: "monthly" });
    const heal = await w.member({ plan: "monthly" });
    await w.db.$executeRawUnsafe(`UPDATE users SET "subscriptionUpdatedAt" = (now() AT TIME ZONE 'UTC') - interval '300 days', "billingCheckedAt" = NULL WHERE id = $1`, quiet.id);
    // A lost renewal webhook: the period ended two hours ago; refreshed more recently than `quiet`.
    await w.db.$executeRawUnsafe(
      `UPDATE users SET "subscriptionUpdatedAt" = (now() AT TIME ZONE 'UTC') - interval '200 days', "billingCheckedAt" = NULL,
              "currentPeriodEnd" = (now() AT TIME ZONE 'UTC') - interval '2 hours' WHERE id = $1`,
      heal.id,
    );
    const { createMembershipReconcile, RECONCILE_CANDIDATES_SQL } = await import("@/lib/cron/tasks/membership-reconcile");
    const order = async () =>
      (await w.db.$queryRawUnsafe<{ id: bigint }[]>(RECONCILE_CANDIDATES_SQL.replace("LIMIT $1", "LIMIT 100000")))
        .map((c) => c.id)
        .filter((id) => id === quiet.id || id === heal.id);
    assert.deepEqual(await order(), [quiet.id, heal.id], "oldest first");
    // A one-row day (the real read + apply + mark): `quiet` is read, nothing changed at the provider.
    const task = createMembershipReconcile({
      listCandidates: async (limit) => {
        const first = (await order()).slice(0, Math.min(limit, 1))[0]!;
        return [{ id: first, subscriptionId: first === quiet.id ? quiet.subscriptionId : heal.subscriptionId }];
      },
      syncClaims: async () => undefined,
      reenqueuePurges: async () => 0,
    });
    const run = () => task.run({ now: new Date(), clock: () => Date.now(), sleep: async () => undefined, after: () => undefined, deadlineMs: Date.now() + 60_000 });
    const day1 = await run();
    assert.equal((day1.detail as { checked: number }).checked, 1);
    const [checked] = await w.db.$queryRawUnsafe<{ at: Date | null }[]>(`SELECT "billingCheckedAt" AS at FROM users WHERE id = $1`, quiet.id);
    assert.ok(checked?.at && Date.now() - checked.at.getTime() < 60_000, "the read stamped billingCheckedAt");
    // `quiet` was confirmed: no longer stale for 24 h, out of the queue; the heal row is first now.
    assert.deepEqual(await order(), [heal.id]);
    await run();
    // The heal row stays eligible (its period end), but behind anything not confirmed since.
    const [healChecked] = await w.db.$queryRawUnsafe<{ at: Date | null }[]>(`SELECT "billingCheckedAt" AS at FROM users WHERE id = $1`, heal.id);
    assert.ok(healChecked?.at, "the heal row was read on day 2");
  });

  it("BIL-14 and the alias: a portal session for the viewer's own customer; none yet → 404 no_customer / 302 to the page", async () => {
    const m = await w.member();
    const r = await w.call(H.portal!, await w.viewerOf(m.id), { method: "POST", path: "/api/billing/portal", body: {} });
    assert.equal(r.res.status, 200);
    assert.match((r.json as { data: { url: string } }).data.url, new RegExp(`/portal/${m.customerId}$`));
    const alias = await w.call(H.alias!, await w.viewerOf(m.id), { path: "/api/customer-portal" });
    assert.equal(alias.res.status, 302);
    assert.match(alias.res.headers.get("location") ?? "", new RegExp(`/portal/${m.customerId}$`));

    const fresh = await w.makeUser();
    const none = await w.call(H.portal!, await w.viewerOf(fresh.id), { method: "POST", path: "/api/billing/portal", body: {} });
    assert.equal(none.res.status, 404);
    assert.equal((none.json as { error: { details: { reason: string } } }).error.details.reason, "no_customer");
    // Tester F1 (975dac41): never a silent bounce. The redirect lands on the pricing page's explained notice.
    const aliasNone = await w.call(H.alias!, await w.viewerOf(fresh.id), { path: "/api/customer-portal" });
    assert.equal(aliasNone.res.status, 302);
    assert.match(aliasNone.res.headers.get("location") ?? "", /\/pricing\?portal=unavailable$/);
  });

  it("tester F1: account-v3 off, the legacy alias — a customer → the provider portal; none → 302 to the explained notice, no provider call", async () => {
    const m = await w.member();
    const fresh = await w.makeUser();
    w.setFlag(false);
    try {
      const alias = await w.call(H.alias!, await w.viewerOf(m.id), { path: "/api/customer-portal" });
      assert.equal(alias.res.status, 307, "NextResponse.redirect's default, as today");
      assert.match(alias.res.headers.get("location") ?? "", new RegExp(`/portal/${m.customerId}$`));
      const mark = w.state.calls.length;
      const none = await w.call(H.alias!, await w.viewerOf(fresh.id), { path: "/api/customer-portal" });
      assert.equal(none.res.status, 307);
      assert.match(none.res.headers.get("location") ?? "", /\/pricing\?portal=unavailable$/);
      assert.deepEqual(w.requestsSince(mark), [], "no provider call without a customer");
    } finally {
      w.setFlag(true);
    }
  });

  it("security review M4: a spent global provider-call budget answers 429 before any provider call; reconcile is not counted", async () => {
    const { PROVIDER_CALL_BUDGET } = await import("@repo/contracts/http/billing");
    const { globalKey } = await import("@/lib/rate-limit-db");
    const key = globalKey(PROVIDER_CALL_BUDGET.bucket);
    const m = await w.member({ plan: "monthly" });
    const spend = (count: number) =>
      w.db.$executeRawUnsafe(
        `INSERT INTO rate_limit_buckets ("key", "count", "resetAt") VALUES ($1, $2, (now() AT TIME ZONE 'UTC') + interval '50 seconds')
         ON CONFLICT ("key") DO UPDATE SET "count" = EXCLUDED."count", "resetAt" = EXCLUDED."resetAt"`,
        key,
        count,
      );
    try {
      await spend(PROVIDER_CALL_BUDGET.limit);
      let mark = w.state.calls.length;
      const portal = await w.call(H.portal!, await w.viewerOf(m.id), { method: "POST", path: "/api/billing/portal", body: {} });
      assert.equal(portal.res.status, 429);
      assert.ok(Number(portal.res.headers.get("retry-after")) > 0, "Retry-After");
      const invoice = await w.call(H.invoice!, await w.viewerOf(m.id), { path: `/api/billing/invoices/${m.orderId}`, params: { paymentId: m.orderId } });
      assert.equal(invoice.res.status, 429);
      assert.deepEqual(w.requestsSince(mark), [], "no provider call once the budget is spent");

      // The reconcile cron keeps its headroom: it reads the provider whatever the members' budget says.
      const { createMembershipReconcile } = await import("@/lib/cron/tasks/membership-reconcile");
      const task = createMembershipReconcile({
        listCandidates: async () => [{ id: m.id, subscriptionId: m.subscriptionId, planInterval: "month" }],
        syncClaims: async () => undefined,
        reenqueuePurges: async () => 0,
      });
      mark = w.state.calls.length;
      const now = Date.now();
      const result = await task.run({ now: new Date(now), clock: () => Date.now(), sleep: async () => undefined, after: () => undefined, deadlineMs: now + 60_000 });
      assert.equal((result.detail as { checked: number; failed: number }).failed, 0);
      assert.ok(w.requestsSince(mark).length > 0, "the reconcile read the provider");

      // A fresh window: the member's call goes through and spends exactly one.
      await spend(0);
      mark = w.state.calls.length;
      const ok = await w.call(H.portal!, await w.viewerOf(m.id), { method: "POST", path: "/api/billing/portal", body: {} });
      assert.equal(ok.res.status, 200);
      const [row] = await w.db.$queryRawUnsafe<{ count: number }[]>(`SELECT "count" FROM rate_limit_buckets WHERE "key" = $1`, key);
      assert.equal(Number(row?.count), 1, "one provider call, one unit");
    } finally {
      await w.db.$executeRawUnsafe(`DELETE FROM rate_limit_buckets WHERE "key" = $1`, key);
    }
  });

  it("security review L9: the portal and card return URLs use BILLING_RETURN_ORIGIN (as the checkout does), never the request's origin", async () => {
    const saved = process.env.BILLING_RETURN_ORIGIN;
    process.env.BILLING_RETURN_ORIGIN = "https://return.example.test/ignored-path";
    try {
      const m = await w.member();
      const returnUrls = (mark: number) =>
        w.requestsSince(mark).filter((c) => c.method === "portalSession").map((c) => String(c.args[1]));
      let mark = w.state.calls.length;
      const r = await w.call(H.portal!, await w.viewerOf(m.id), { method: "POST", path: "/api/billing/portal", body: {} });
      assert.equal(r.res.status, 200);
      assert.deepEqual(returnUrls(mark), ["https://return.example.test/settings/membership"]);
      mark = w.state.calls.length;
      const alias = await w.call(H.alias!, await w.viewerOf(m.id), { path: "/api/customer-portal" });
      assert.equal(alias.res.status, 302);
      assert.deepEqual(returnUrls(mark), ["https://return.example.test/settings/membership"]);
      mark = w.state.calls.length;
      const card = await w.call(H.card!, await w.viewerOf(m.id), {
        method: "POST",
        path: "/api/subscription/payment-method",
        body: {},
        headers: { "idempotency-key": randomUUID() },
      });
      assert.equal(card.res.status, 200, JSON.stringify(card.json));
      assert.deepEqual(returnUrls(mark), ["https://return.example.test/settings/membership?payment=updated"]);
    } finally {
      if (saved === undefined) delete process.env.BILLING_RETURN_ORIGIN;
      else process.env.BILLING_RETURN_ORIGIN = saved;
    }
  });
});
