/**
 * The membership actions (phase-10 plan §7.1 BIL-7…13, INT-P2, DEV-1; §8.3-8.5 D6; §12.2 `subscription-pause.test.ts`)
 * on a real Postgres, the provider reached through the real registry seam with the in-memory adapter installed
 * (test/helpers/membership-world.ts). What each test proves:
 *   - pause (PAUSE_MODE=defer): the provider's next charge moves to `periodEnd + 1 month` (read back from the provider), the
 *     window and both MEMBERSHIP_PAUSE_EDGE rows are written, an Idempotency-Key replay answers the same body without a
 *     second provider call; the 409 / 402 rejections; cancel pause (provider date back, window and jobs gone, the
 *     year's pause given back) and resume now (window cleared, claims synced, `pause_end`);
 *   - INT-P2 (worker-signed, kid `wk`): the start edge syncs the claims and emits `entitlement:changed {cause:
 *     "pause_start"}` with `entitled:false`; the end edge reads the provider and clears the window; unsigned → 401;
 *   - change plan: upgrade now (the provider charges the prorated amount at once), downgrade at renewal (`switching`),
 *     keep yearly (DELETE), a provider decline → 409 `payment_declined` with its message, past due → 402; the preview is
 *     the local estimate (the provider has no exact preview); a provider timeout → 502 `{kind: timeout}`;
 *   - cancel with the P10 body (the reason reaches the provider) and resume; the payment-method link and its return URL;
 *   - DEV-1 simulate (x-e2e-token) puts the caller's own row into past_due through the product's writers.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { ok } from "@repo/contracts/http/envelope";
import { MembershipActionData, ChangePlanData, PaymentMethodData, PlanChangePreviewData } from "@repo/contracts/http/billing";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { pauseEdgeDedupeKey } from "@repo/contracts/internal/jobs";
import type { RouteHandler } from "@/lib/api/route";
import { addMonthsUtc, PAUSE_END_EDGE_DELAY_MS } from "@/lib/billing/pause-rules";
import { membershipWorld, TEST_URL, uuid, type MembershipWorld } from "../helpers/membership-world";

const DAY = 86_400_000;

describe("P10 membership actions (Postgres + in-memory provider)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let w!: MembershipWorld;
  const H: Record<string, RouteHandler> = {};
  const WK = `wk:${randomBytes(32).toString("base64")}`;
  const E2E_TOKEN = randomBytes(16).toString("hex");

  before(async () => {
    w = await membershipWorld();
    // The web's ring also holds the worker's `wk` key (INT-P1…P3; owner action for deployed envs).
    process.env.INTERNAL_API_SECRET = `${process.env.INTERNAL_API_SECRET},${WK}`;
    process.env.E2E_TEST_TOKEN = E2E_TOKEN;
    H.pause = (await import("@/app/api/subscription/pause/route")).POST as RouteHandler;
    H.resume = (await import("@/app/api/subscription/resume/route")).POST as unknown as RouteHandler;
    H.cancel = (await import("@/app/api/subscription/cancel/route")).POST as unknown as RouteHandler;
    const cp = await import("@/app/api/subscription/change-plan/route");
    H.change = cp.POST as unknown as RouteHandler;
    H.keep = cp.DELETE as unknown as RouteHandler;
    H.preview = (await import("@/app/api/subscription/change-plan/preview/route")).POST as unknown as RouteHandler;
    H.method = (await import("@/app/api/subscription/payment-method/route")).POST as RouteHandler;
    H.edge = (await import("@/app/api/internal/billing/pause-edge/route")).POST as RouteHandler;
    H.simulate = (await import("@/app/api/dev/billing/simulate/route")).POST as unknown as RouteHandler;
  });

  after(async () => {
    await w?.teardown();
  });

  const row = (id: bigint) =>
    w.db.user.findUniqueOrThrow({
      where: { id },
      select: { pausedFrom: true, pausedUntil: true, lastPausedAt: true, currentPeriodEnd: true, scheduledPlanKey: true, cancelAtPeriodEnd: true, subscriptionStatus: true, lastPaymentFailedAt: true },
    });
  const edgeJobs = (id: bigint) =>
    w.db.$queryRawUnsafe<{ dedupeKey: string; runAt: Date; status: string }[]>(
      `SELECT "dedupeKey", "runAt", status::text AS status FROM jobs WHERE "userId" = $1 AND kind = 'MEMBERSHIP_PAUSE_EDGE' ORDER BY "runAt"`,
      id,
    );

  async function signedEdge(userRef: string, edge: "start" | "end", nowMs: number) {
    const body = { v: 1, userRef, edge };
    const text = JSON.stringify(body);
    const headers = signInternal({ keys: parseKeyRing(WK), kid: "wk", method: "POST", path: "/api/internal/billing/pause-edge", body: text, nowMs: Date.now() });
    return w.call(H.edge!, null, { method: "POST", path: "/api/internal/billing/pause-edge", headers: { ...headers }, body: text, now: nowMs });
  }

  it("pause (defer): the next charge moves a month, the window and both edge jobs are written; a replay answers the same body", async () => {
    const m = await w.member({ plan: "monthly", periodEndDays: 12 });
    const before = await row(m.id);
    const key = uuid();
    const mark = w.state.calls.length;
    const r = await w.call(H.pause!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/pause", body: { months: 1 }, headers: { "idempotency-key": key } });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const data = ok(MembershipActionData).parse(r.json).data;
    assert.equal(data.membership.state, "paused");
    assert.equal(data.membership.pause?.phase, "scheduled");
    const from = before.currentPeriodEnd!;
    const until = addMonthsUtc(from, 1);
    assert.equal(w.state.subscriptions.get(m.subscriptionId)!.currentPeriodEnd?.toISOString(), until.toISOString(), "the provider's next charge = periodEnd + 1 month");
    assert.ok(w.requestsSince(mark).some((q) => q.method === "deferRenewal" && q.args[0] === m.subscriptionId));
    const after1 = await row(m.id);
    assert.equal(after1.pausedFrom?.toISOString(), from.toISOString());
    assert.equal(after1.pausedUntil?.toISOString(), until.toISOString());
    assert.ok(after1.lastPausedAt);
    const jobs = await edgeJobs(m.id);
    assert.deepEqual(
      jobs.map((j) => j.dedupeKey),
      [pauseEdgeDedupeKey(m.id, "start", from.toISOString().slice(0, 10)), pauseEdgeDedupeKey(m.id, "end", new Date(until.getTime() + PAUSE_END_EDGE_DELAY_MS).toISOString().slice(0, 10))],
    );
    assert.equal(jobs[0]!.runAt.toISOString(), from.toISOString());
    assert.ok(w.events.some((e) => e.event === "membership_paused" && e.who === m.ref));
    assert.ok(w.kicks.length > 0, "the worker was told the start edge's runAt");

    const calls = w.state.calls.length;
    const replay = await w.call(H.pause!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/pause", body: { months: 1 }, headers: { "idempotency-key": key } });
    assert.equal(replay.res.status, 200);
    assert.equal(replay.res.headers.get("idempotent-replayed"), "true");
    assert.deepEqual(replay.json, r.json);
    assert.equal(w.state.calls.length, calls, "a replay reaches no provider");

    const again = await w.call(H.pause!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/pause", body: { months: 1 }, headers: { "idempotency-key": uuid() } });
    assert.equal(again.res.status, 409);
    assert.equal((again.json as { error: { details: { reason: string } } }).error.details.reason, "already_paused");
  });

  it("pause rejections: a trial → 409 trial_active; past due → 402; cancelling → 409 already_cancelling; no key → 400", async () => {
    const trial = await w.member({ trialDays: 7, periodEndDays: 5, createdDaysAgo: 2 });
    const r1 = await w.call(H.pause!, await w.viewerOf(trial.id), { method: "POST", path: "/api/subscription/pause", body: { months: 1 }, headers: { "idempotency-key": uuid() } });
    assert.equal(r1.res.status, 409);
    assert.equal((r1.json as { error: { details: { reason: string } } }).error.details.reason, "trial_active");

    const due = await w.member({ status: "on_hold", periodEndDays: 10 });
    const r2 = await w.call(H.pause!, await w.viewerOf(due.id), { method: "POST", path: "/api/subscription/pause", body: { months: 1 }, headers: { "idempotency-key": uuid() } });
    assert.equal(r2.res.status, 402);
    assert.equal((r2.json as { error: { code: string } }).error.code, "payment_update_required");

    const leaving = await w.member({ cancel: true });
    const r3 = await w.call(H.pause!, await w.viewerOf(leaving.id), { method: "POST", path: "/api/subscription/pause", body: { months: 1 }, headers: { "idempotency-key": uuid() } });
    assert.equal(r3.res.status, 409);
    assert.equal((r3.json as { error: { details: { reason: string } } }).error.details.reason, "already_cancelling");

    const r4 = await w.call(H.pause!, await w.viewerOf(leaving.id), { method: "POST", path: "/api/subscription/pause", body: { months: 1 } });
    assert.equal(r4.res.status, 400);
  });

  it("cancel pause (scheduled): the provider's next charge goes back, the window and the edge jobs go, the year's pause is given back", async () => {
    const m = await w.member({ periodEndDays: 15 });
    const before = await row(m.id);
    const p = await w.call(H.pause!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/pause", body: { months: 1 }, headers: { "idempotency-key": uuid() } });
    assert.equal(p.res.status, 200);
    const r = await w.call(H.resume!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/resume", body: { what: "pause" } });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.equal(ok(MembershipActionData).parse(r.json).data.membership.state, "active");
    assert.equal(w.state.subscriptions.get(m.subscriptionId)!.currentPeriodEnd?.toISOString(), before.currentPeriodEnd!.toISOString());
    const after1 = await row(m.id);
    assert.equal(after1.pausedFrom, null);
    assert.equal(after1.pausedUntil, null);
    assert.equal(after1.lastPausedAt, null);
    assert.deepEqual(await edgeJobs(m.id), []);
    assert.ok(w.events.some((e) => e.event === "membership_pause_cancelled" && e.who === m.ref));
    const nothing = await w.call(H.resume!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/resume", body: { what: "pause" } });
    assert.equal(nothing.res.status, 409);
    assert.equal((nothing.json as { error: { details: { reason: string } } }).error.details.reason, "nothing_to_resume");
  });

  it("INT-P2 start edge → claims + pause_start (not entitled); resume now → window cleared, claims, pause_end; end edge reads the provider", async () => {
    const m = await w.member({ periodEndDays: 10 });
    const p = await w.call(H.pause!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/pause", body: { months: 1 }, headers: { "idempotency-key": uuid() } });
    assert.equal(p.res.status, 200);
    const { pausedFrom, pausedUntil } = await row(m.id);
    const inside = pausedFrom!.getTime() + DAY;

    const unsigned = await w.call(H.edge!, null, { method: "POST", path: "/api/internal/billing/pause-edge", body: { v: 1, userRef: m.ref, edge: "start" }, now: inside });
    assert.equal(unsigned.res.status, 401);

    const emitsBefore = w.emits.length;
    const start = await signedEdge(m.ref, "start", inside);
    assert.equal(start.res.status, 200, JSON.stringify(start.json));
    assert.equal((start.json as { data: { state: string } }).data.state, "paused");
    assert.ok(start.recorded.claimsSyncs.includes(m.id), "the Clerk claims were synced (seam)");
    const startEmit = w.emits.slice(emitsBefore).find((e) => e.event === "entitlement:changed" && e.targets[0]?.userRef === m.ref);
    assert.equal(startEmit?.data.cause, "pause_start");
    // The claims a sync would write now: not entitled, paused (lib/auth/claims.ts).
    const { computeClaims, CLAIMS_SELECT } = await import("@/lib/auth/claims");
    const claimsRow = await w.db.user.findUniqueOrThrow({ where: { id: m.id }, select: CLAIMS_SELECT });
    const claims = computeClaims(claimsRow, new Date(inside));
    assert.equal(claims.entitled, false);
    assert.equal(claims.paused, true);
    assert.equal(claims.lapsed, false);

    // Resume now inside the window: access back at once, the provider's next charge stays on `until`.
    const r = await w.call(H.resume!, await w.viewerOf(m.id, new Date(inside)), { method: "POST", path: "/api/subscription/resume", body: { what: "pause" }, now: inside });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.equal(ok(MembershipActionData).parse(r.json).data.membership.state, "active");
    assert.ok(r.recorded.claimsSyncs.includes(m.id));
    assert.ok(w.emits.some((e) => e.event === "entitlement:changed" && e.targets[0]?.userRef === m.ref && e.data.cause === "pause_end"));
    const resumed = await row(m.id);
    assert.equal(resumed.pausedFrom, null);
    assert.ok(resumed.lastPausedAt, "resuming early keeps the year's pause used");
    assert.equal(w.state.subscriptions.get(m.subscriptionId)!.currentPeriodEnd?.toISOString(), pausedUntil!.toISOString());

    // An end edge after a cleared window changes nothing and answers the state.
    const end = await signedEdge(m.ref, "end", pausedUntil!.getTime() + PAUSE_END_EDGE_DELAY_MS);
    assert.equal(end.res.status, 200);
    assert.equal((end.json as { data: { state: string } }).data.state, "active");
  });

  it("INT-P2 end edge: no renewal webhook cleared the window → the provider is read, the window cleared, pause_end", async () => {
    const m = await w.member({ periodEndDays: 8 });
    await w.call(H.pause!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/pause", body: { months: 1 }, headers: { "idempotency-key": uuid() } });
    const { pausedUntil } = await row(m.id);
    const at = pausedUntil!.getTime() + PAUSE_END_EDGE_DELAY_MS;
    const mark = w.state.calls.length;
    const end = await signedEdge(m.ref, "end", at);
    assert.equal(end.res.status, 200, JSON.stringify(end.json));
    assert.ok(w.requestsSince(mark).some((q) => q.method === "retrieveSubscription" && q.args[0] === m.subscriptionId), "the end edge read the provider");
    const after1 = await row(m.id);
    assert.equal(after1.pausedFrom, null);
    assert.equal(after1.pausedUntil, null);
    assert.ok(end.recorded.claimsSyncs.includes(m.id));
  });

  it("change plan: upgrade now (charged the prorated amount), downgrade at renewal, keep yearly, a decline → 409 payment_declined", async () => {
    const m = await w.member({ plan: "monthly", periodEndDays: 13 });
    const pv = await w.call(H.preview!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/change-plan/preview", body: { plan: "yearly" } });
    assert.equal(pv.res.status, 200, JSON.stringify(pv.json));
    const preview = ok(PlanChangePreviewData).parse(pv.json).data;
    assert.equal(preview.change, "upgrade");
    assert.equal(preview.preview, null, "the provider has no exact preview");
    // The local estimate: US$50 less the unused 13 days of the US$5 month.
    assert.ok(preview.estimate && preview.estimate.amountCents < 5000 && preview.estimate.amountCents > 4500, `estimate ${preview.estimate?.amountCents}`);

    const mark = w.state.calls.length;
    const up = await w.call(H.change!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/change-plan", body: { plan: "yearly" }, headers: { "idempotency-key": uuid() } });
    assert.equal(up.res.status, 200, JSON.stringify(up.json));
    const upData = ok(ChangePlanData).parse(up.json).data;
    assert.equal(upData.change, "upgrade");
    assert.equal(upData.paymentLink, null);
    assert.equal(upData.membership.state, "active_yearly");
    assert.deepEqual(
      w.requestsSince(mark).filter((c) => c.method === "changePlan").map((c) => c.args),
      [[m.subscriptionId, { productId: w.products.yearly, timing: "now" }]],
      "the provider charges the prorated difference now",
    );

    const down = await w.call(H.change!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/change-plan", body: { plan: "monthly" }, headers: { "idempotency-key": uuid() } });
    assert.equal(down.res.status, 200, JSON.stringify(down.json));
    assert.equal(ok(ChangePlanData).parse(down.json).data.membership.state, "switching");
    assert.equal((await row(m.id)).scheduledPlanKey, "monthly");

    const keep = await w.call(H.keep!, await w.viewerOf(m.id), { method: "DELETE", path: "/api/subscription/change-plan" });
    assert.equal(keep.res.status, 200, JSON.stringify(keep.json));
    assert.equal((keep.json as { data: { membership: { state: string } } }).data.membership.state, "active_yearly");
    const again = await w.call(H.keep!, await w.viewerOf(m.id), { method: "DELETE", path: "/api/subscription/change-plan" });
    assert.equal(again.res.status, 409);
    assert.equal((again.json as { error: { details: { reason: string } } }).error.details.reason, "no_scheduled_change");

    const d = await w.member({ plan: "monthly" });
    w.provider.failNext("changePlan", "rejected", 1);
    const declined = await w.call(H.change!, await w.viewerOf(d.id), { method: "POST", path: "/api/subscription/change-plan", body: { plan: "yearly" }, headers: { "idempotency-key": uuid() } });
    assert.equal(declined.res.status, 409);
    const e = (declined.json as { error: { message: string; details: { reason: string } } }).error;
    assert.equal(e.details.reason, "payment_declined");
    assert.match(e.message, /declined/);

    const due = await w.member({ status: "on_hold" });
    const r402 = await w.call(H.change!, await w.viewerOf(due.id), { method: "POST", path: "/api/subscription/change-plan", body: { plan: "yearly" }, headers: { "idempotency-key": uuid() } });
    assert.equal(r402.res.status, 402);
  });

  // fix-r10 item 3 (staging e3085453: "Switch to yearly … Prorated today" offered while the renewal was unconfirmed):
  // an active plan whose period end has passed cannot switch until the renewal lands: nothing is asked of the provider.
  it("change plan while the renewal is unconfirmed (period end passed): 409 renewal_unconfirmed, no charge", async () => {
    const m = await w.member({ plan: "monthly", periodEndDays: -2 });
    const mark = w.state.calls.length;
    const product = w.state.subscriptions.get(m.subscriptionId)!.productId;
    for (const [h, path] of [[H.preview!, "/api/subscription/change-plan/preview"], [H.change!, "/api/subscription/change-plan"]] as const) {
      for (const plan of ["yearly", "monthly"]) {
        const r = await w.call(h, await w.viewerOf(m.id), { method: "POST", path, body: { plan }, headers: { "idempotency-key": uuid() } });
        if (plan === "monthly" && r.res.status === 409 && (r.json as { error: { details: { reason: string } } }).error.details.reason !== "renewal_unconfirmed") continue; // already monthly
        assert.equal(r.res.status, 409, `${path} ${plan}: ${JSON.stringify(r.json)}`);
        assert.equal((r.json as { error: { details: { reason: string } } }).error.details.reason, "renewal_unconfirmed");
      }
    }
    assert.deepEqual(w.requestsSince(mark).filter((c) => c.method === "changePlan"), [], "nothing asked of the provider: nothing charged");
    assert.equal(w.state.subscriptions.get(m.subscriptionId)!.productId, product, "plan unchanged");
  });

  it("the preview: a provider read that times out answers 502 {kind: timeout}", async () => {
    const m = await w.member({ plan: "monthly" });
    w.provider.failNext("retrieveSubscription", "timeout", 1);
    try {
      const r = await w.call(H.preview!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/change-plan/preview", body: { plan: "yearly" } });
      assert.equal(r.res.status, 502);
      const err = (r.json as { error: { code: string; details: { kind: string; provider: string } } }).error;
      assert.equal(err.details.kind, "timeout");
      assert.equal(err.details.provider, "billing");
    } finally {
      w.provider.failNext("retrieveSubscription", "timeout", 0);
    }
  });

  it("cancel with the P10 body (the reason reaches the provider), then resume", async () => {
    const m = await w.member({ plan: "monthly" });
    // What the provider was asked (the spy keeps the cancellation input as well as the id).
    const asked: unknown[][] = [];
    const scheduleCancel = w.provider.scheduleCancel;
    w.provider.scheduleCancel = async (id, input) => {
      asked.push([id, input]);
      return scheduleCancel(id, input);
    };
    let r;
    try {
      r = await w.call(H.cancel!, await w.viewerOf(m.id), {
        method: "POST",
        path: "/api/subscription/cancel",
        body: { feedback: "too_expensive", comment: "  testing  ", offerShown: "both" },
      });
    } finally {
      w.provider.scheduleCancel = scheduleCancel;
    }
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.equal(ok(MembershipActionData).parse(r.json).data.membership.state, "cancelling");
    assert.equal(w.state.subscriptions.get(m.subscriptionId)!.cancelAtPeriodEnd, true);
    assert.deepEqual(
      asked,
      [[m.subscriptionId, { reason: "too_expensive", comment: "testing" }]],
      "the reason and the trimmed comment reach the provider",
    );
    assert.ok(w.events.some((e) => e.event === "cancel_confirmed" && e.props.offerShown === "both" && e.props.hasComment === true));
    // verify-1 m14: "You cancelled on {date}" comes from the audit row the cancel writes (ids only, no comment), read
    // back by BIL-3's facts read for a cancelling member.
    const cancelledAt = ok(MembershipActionData).parse(r.json).data.membership.cancelledAt;
    assert.ok(cancelledAt, "the cancel answer carries the date");
    const audits = await w.db.$queryRawUnsafe<{ action: string; meta: Record<string, unknown> }[]>(
      `SELECT action, meta FROM audit_logs WHERE "targetType" = 'subscription' AND "targetId" = $1`,
      m.subscriptionId,
    );
    assert.deepEqual(audits.map((a) => a.action), ["billing.cancel_scheduled"]);
    assert.ok(!JSON.stringify(audits[0]!.meta).includes("testing"), "never the comment");
    const { getMembershipWithFacts } = await import("@/lib/billing/membership.server");
    const read = await getMembershipWithFacts(await w.viewerOf(m.id), new Date(), w.db as never);
    assert.equal(read.state, "cancelling");
    assert.ok(read.cancelledAt && Math.abs(Date.parse(read.cancelledAt) - Date.parse(cancelledAt)) < 60_000, `${read.cancelledAt} vs ${cancelledAt}`);
    const twice = await w.call(H.cancel!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/cancel", body: { feedback: "other", offerShown: "none" } });
    assert.equal(twice.res.status, 409);
    assert.equal((twice.json as { error: { details: { reason: string } } }).error.details.reason, "already_cancelling");
    const bad = await w.call(H.cancel!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/cancel", body: { feedback: "other" } });
    assert.equal(bad.res.status, 400, "offerShown is required");
    const res = await w.call(H.resume!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/resume", body: {} });
    assert.equal(res.res.status, 200, JSON.stringify(res.json));
    assert.equal(ok(MembershipActionData).parse(res.json).data.membership.state, "active");
    assert.equal(w.state.subscriptions.get(m.subscriptionId)!.cancelAtPeriodEnd, false);
  });

  it("payment method: a portal link for the member's own customer that returns to /settings/membership?payment=updated on the billing return origin", async () => {
    const { billingReturnUrl } = await import("@/lib/billing/membership-actions.server");
    const m = await w.member({ status: "on_hold", periodEndDays: 9 });
    const mark = w.state.calls.length;
    const r = await w.call(H.method!, await w.viewerOf(m.id), { method: "POST", path: "/api/subscription/payment-method", body: {}, headers: { "idempotency-key": uuid() } });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const data = ok(PaymentMethodData).parse(r.json).data;
    assert.equal(data.paymentLink, `https://pay.memory.invalid/portal/${m.customerId}`);
    assert.deepEqual(
      w.requestsSince(mark).filter((c) => c.method === "portalSession").map((c) => c.args),
      // Security review L9: the billing return origin (BILLING_RETURN_ORIGIN, else the canonical site), never the
      // request's origin.
      [[m.customerId, billingReturnUrl("/settings/membership?payment=updated", process.env)]],
      "back to the billing return origin",
    );
  });

  it("DEV-1 simulate (x-e2e-token): the caller's row goes past due through the product's writers; no token → 404", async () => {
    const m = await w.member({ plan: "monthly" });
    const viewer = await w.viewerOf(m.id);
    const none = await w.call(H.simulate!, viewer, { method: "POST", path: "/api/dev/billing/simulate?state=past_due" });
    assert.equal(none.res.status, 404);
    const r = await w.call(H.simulate!, viewer, { method: "POST", path: "/api/dev/billing/simulate?state=past_due", headers: { "x-e2e-token": E2E_TOKEN } });
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.equal((r.json as { data: { membership: { state: string } } }).data.membership.state, "past_due");
    const after1 = await row(m.id);
    assert.equal(after1.subscriptionStatus, "past_due");
    assert.ok(after1.lastPaymentFailedAt);
  });
});
