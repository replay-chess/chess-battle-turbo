// Phase-04 plan 8.5.1, 12.3 ("Activation: entitled → active; recorded failure → failed; provider self-heal path →
// active; a foreign checkout → stays pending"; tester F2 975dac41: a checkout_id that is not the row's own, unknown to the
// provider or not the viewer's → `not_found`, never a pending plan) at the logic level, against the in-memory billing provider (the
// neutral interface): ownership by our reference or the row's provider customer, a paid checkout's subscription or
// lifetime order applied through the webhook's compare-and-set, the wait / bucket / force rules. The route, `rc_act`
// and the SQL run on Postgres in test/api/billing.contract.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PENDING_CHECKOUT_TTL_MS } from "@repo/contracts/http/billing";
import { trialEntitlementFixture } from "@repo/contracts/http/fixtures/p04";
import { ApiError } from "@/lib/api/api-error";
import type { ApplyOptions, ApplyOutcome } from "@/lib/billing/entitlement";
import type { EntitlementSummary } from "@/lib/billing/entitlement-rules";
import { createMemoryProvider, type MemoryProvider } from "@/lib/billing/providers/memory";
import { BillingConfigError, BillingProviderError, type BillingProvider, type OrderSnapshot, type SubscriptionSnapshot } from "@/lib/billing/providers/types";
import { viewerFixture } from "@/test/helpers/route-harness";
import { maskEmail, ownsCheckout, resolveActivation, shortReference, type ActivationDeps, type ActivationRow } from "./billing";

const NOW = new Date("2026-11-05T12:00:30.000Z");
const PENDING_AT = new Date("2026-11-05T12:00:00.000Z");
const REF = "cviewer00000000000000000000";
const viewer = viewerFixture({
  clerkUserId: "user_me",
  entitlement: { member: false, entitled: false, state: "none", status: null, planKey: null, interval: null, priceCents: null, trial: { eligible: true } },
  billing: { email: "knight.owl@gmail.com", billingCustomerId: null, subscriptionId: null },
});

const trialSummary: EntitlementSummary = {
  entitled: true,
  plan: "player",
  planKey: "monthly",
  interval: "month",
  priceCents: 500,
  status: "active",
  subscriptionId: "sub_8F2KXQ9PQ1",
  currentPeriodEnd: "2026-11-12T12:00:00.000Z",
  cancelAtPeriodEnd: false,
  trial: { active: true, used: true, endsAt: "2026-11-12T12:00:00.000Z", daysLeft: 7 },
};
const lifetimeSummary: EntitlementSummary = {
  ...trialSummary,
  planKey: "lifetime",
  interval: null,
  priceCents: 20000,
  subscriptionId: "ord_L1FETIME01",
  currentPeriodEnd: null,
  trial: { active: false, used: true, endsAt: null, daysLeft: 0 },
};

type Seen = { subs: { snapshot: SubscriptionSnapshot; options: ApplyOptions }[]; lifetimes: OrderSnapshot[]; limits: number; forced: boolean[]; warns: string[] };

/**
 * A memory provider with one checkout this viewer started (`productKey`), optionally paid; the row points at it.
 * `ref` = the customer's external id the checkout carries (our reference unless a test forges another).
 */
async function world(opts: { productKey?: "monthly" | "yearly" | "lifetime"; paid?: boolean; ref?: string; row?: Partial<ActivationRow> } = {}) {
  const memory = createMemoryProvider({ now: NOW });
  const productKey = opts.productKey ?? "monthly";
  const { sessionId } = await memory.createCheckout({
    productKey, productId: memory.productId(productKey)!, customerRef: opts.ref ?? REF, customerId: null, email: "knight.owl@gmail.com",
    name: null, metadata: {}, trial: productKey !== "lifetime", successUrl: "https://x.test/a", returnUrl: "https://x.test/b", theme: "system",
  });
  if (opts.paid) memory.pay(sessionId);
  const r: ActivationRow = {
    email: "knight.owl@gmail.com",
    billingCustomerId: null,
    subscriptionProductId: null,
    planInterval: null,
    pendingCheckoutSessionId: sessionId,
    pendingCheckoutPlan: productKey,
    pendingCheckoutAt: PENDING_AT,
    trialOfferedAt: productKey === "lifetime" ? null : PENDING_AT,
    lastPaymentFailedAt: null,
    ...opts.row,
  };
  return { memory, sessionId, row: r };
}

function deps(
  r: ActivationRow | null,
  provider: BillingProvider | null,
  over: Partial<ActivationDeps> & { allow?: boolean; outcome?: ApplyOutcome } = {},
) {
  const { allow = true, outcome, ...rest } = over;
  const seen: Seen = { subs: [], lifetimes: [], limits: 0, forced: [], warns: [] };
  const d: ActivationDeps = {
    readRow: async () => r,
    provider: () => provider,
    allowProviderCheck: async (_user, o) => (seen.limits++, seen.forced.push(o?.force === true), allow),
    applySubscription: async (snapshot, options) => {
      seen.subs.push({ snapshot, options });
      return outcome ?? { status: "applied", changed: true, userId: 1n, userRef: REF, entitlement: trialSummary };
    },
    applyLifetime: async (order) => {
      seen.lifetimes.push(order);
      return outcome ?? { status: "applied", changed: true, userId: 1n, userRef: REF, entitlement: lifetimeSummary };
    },
    toWire: (summary) => (summary.planKey === "lifetime" ? { ...trialEntitlementFixture, planKey: "lifetime" as never, interval: null, priceCents: 20000 } : trialEntitlementFixture),
    warn: (m) => void seen.warns.push(m),
    ...rest,
  };
  return { d, seen };
}

const opts = { provider: true, now: NOW };

describe("resolveActivation", () => {
  it("an entitled viewer is active with no statement (via db)", async () => {
    let reads = 0;
    const member = viewerFixture();
    const out = await resolveActivation(member, {}, opts, { ...deps(null, null).d, readRow: async () => (reads++, null) });
    assert.equal(out.data.state, "active");
    assert.equal(out.via, "db");
    assert.equal(reads, 0);
    assert.equal(out.data.reference, "sub_fixture", "an 11-character id is shown whole");
    assert.equal(out.data.emailMasked, "f•••@example.test");
    assert.deepEqual(out.data.plan, { interval: "month", priceCents: viewerFixture().entitlement.priceCents, lifetime: false });
  });

  it("a failure recorded after the pending checkout started → failed {declined}; an older one does not count", async () => {
    const { row, memory } = await world({ row: { lastPaymentFailedAt: new Date(PENDING_AT.getTime() + 1) } });
    const failed = await resolveActivation(viewer, {}, opts, deps(row, memory).d);
    assert.deepEqual([failed.data.state, failed.data.reason], ["failed", "declined"]);
    const older = deps({ ...row, lastPaymentFailedAt: new Date(PENDING_AT.getTime() - 60_000) }, memory, { allow: false });
    assert.equal((await resolveActivation(viewer, {}, opts, older.d)).data.state, "pending");
  });

  it("regression: decline-blocks-self-heal (FIX-1): after a recorded decline, the return's checkout_id or Check Again still find a later success", async () => {
    const { row, memory, sessionId } = await world({ paid: true, row: { lastPaymentFailedAt: new Date(PENDING_AT.getTime() + 1_000) } });
    // The provider's return with the paid checkout: asked at once, applied through the CAS → active.
    const ret = deps(row, memory);
    const healed = await resolveActivation(viewer, { checkout_id: sessionId }, opts, ret.d);
    assert.deepEqual([healed.data.state, healed.via, healed.providerCalled], ["active", "self_heal", true]);
    assert.equal(ret.seen.subs.length, 1);
    // Check Again (force=1, no checkout_id): the row's pending checkout → active.
    const again = deps(row, memory);
    const forced = await resolveActivation(viewer, { force: "1" }, opts, again.d);
    assert.deepEqual([forced.data.state, forced.via, again.seen.forced], ["active", "self_heal", [true]], "force spends its own bucket (M4)");
    // The provider still says nothing entitles → the decline stands.
    const still = deps(row, memory, { outcome: { status: "applied", changed: false, userId: 1n, userRef: REF, entitlement: { ...trialSummary, entitled: false } } });
    const failed = await resolveActivation(viewer, { checkout_id: sessionId }, opts, still.d);
    assert.deepEqual([failed.data.state, failed.data.reason, failed.providerCalled], ["failed", "declined", true]);
    // The passive poll (neither) never asks the provider after a decline.
    const passive = deps(row, memory);
    const p = await resolveActivation(viewer, {}, opts, passive.d);
    assert.deepEqual([p.data.state, p.providerCalled, passive.seen.limits], ["failed", false, 0]);
  });

  it("the RSC first paint (provider: false) never asks the provider or the limiter", async () => {
    const { row, memory, sessionId } = await world({ paid: true });
    const { d, seen } = deps(row, memory);
    const out = await resolveActivation(viewer, { checkout_id: sessionId }, { provider: false, now: NOW }, d);
    assert.deepEqual([out.data.state, out.providerCalled, seen.limits], ["pending", false, 0]);
    assert.equal(memory.state.calls.filter((c) => c.method !== "createCheckout").length, 0);
  });

  it("before 6 s, or when the provider-activation bucket says no, the answer is pending without the provider", async () => {
    const { row, memory, sessionId } = await world({ paid: true });
    const early = deps({ ...row, pendingCheckoutAt: new Date(NOW.getTime() - 5_000) }, memory);
    assert.equal((await resolveActivation(viewer, { checkout_id: sessionId }, opts, early.d)).providerCalled, false);
    assert.equal(early.seen.limits, 0);
    const limited = deps(row, memory, { allow: false });
    const out = await resolveActivation(viewer, { checkout_id: sessionId }, opts, limited.d);
    assert.deepEqual([out.data.state, out.providerCalled, limited.seen.limits], ["pending", false, 1]);
  });

  it("self-heal: a paid checkout of the viewer → its subscription applied through the CAS (no event-time override) → active", async () => {
    const { row, memory, sessionId } = await world({ paid: true });
    const { d, seen } = deps(row, memory);
    const out = await resolveActivation(viewer, { checkout_id: sessionId }, opts, d);
    assert.deepEqual([out.data.state, out.via, out.providerCalled], ["active", "self_heal", true]);
    const subId = memory.state.checkouts.get(sessionId)!.subscriptionId;
    assert.equal(seen.subs[0]!.snapshot.subscriptionId, subId);
    assert.deepEqual(seen.subs[0]!.options, { source: "api", userId: 1n });
    assert.equal(out.data.entitlement, trialEntitlementFixture);
    assert.equal(out.data.reference, "sub_8F2K…Q1", "the applied subscription");
    assert.equal(out.data.waitedMs, 30_000);
  });

  it("the row's pending checkout is used without a checkout_id; a missing order subscription falls back to the customer's primary one", async () => {
    const { row, memory, sessionId } = await world({ paid: true });
    const subId = memory.state.checkouts.get(sessionId)!.subscriptionId!;
    const noSubOnOrder: BillingProvider = {
      ...memory,
      ordersOfCheckout: async (id) => (await memory.ordersOfCheckout(id)).map((o) => ({ ...o, subscriptionId: null })),
      retrieveCheckout: async (id) => ({ ...(await memory.retrieveCheckout(id)), subscriptionId: null }),
    };
    const { d, seen } = deps(row, noSubOnOrder);
    assert.equal((await resolveActivation(viewer, {}, opts, d)).data.state, "active");
    assert.equal(seen.subs[0]!.snapshot.subscriptionId, subId);
    assert.ok(memory.state.calls.some((c) => c.method === "listSubscriptions"));
  });

  it("a stale, duplicate or superseded CAS answer that is entitled is still active (a webhook won the race)", async () => {
    const { row, memory, sessionId } = await world({ paid: true });
    for (const outcome of [
      { status: "stale", changed: false, userId: 1n, userRef: REF, entitlement: trialSummary },
      { status: "duplicate", changed: false, userId: 1n, userRef: REF, entitlement: trialSummary, kept: "sub_other" },
      { status: "superseded", changed: false, userId: 1n, userRef: REF, entitlement: lifetimeSummary, live: true },
    ] satisfies ApplyOutcome[]) {
      const { d } = deps(row, memory, { outcome });
      assert.equal((await resolveActivation(viewer, { checkout_id: sessionId }, opts, d)).data.state, "active", outcome.status);
    }
    const { d } = deps(row, memory, { outcome: { status: "unmatched", changed: false } });
    assert.equal((await resolveActivation(viewer, { checkout_id: sessionId }, opts, d)).data.state, "pending");
  });

  it("a foreign or unknown checkout is never acted on: not_found (tester F2), a warn log, no write", async () => {
    // The row's own pending checkout, but another customer's at the provider (!ownsCheckout).
    const foreign = await world({ paid: true, ref: "cotheruser0000000000000000" });
    const { d, seen } = deps(foreign.row, foreign.memory);
    const out = await resolveActivation(viewer, { checkout_id: foreign.sessionId }, opts, d);
    assert.deepEqual([out.data.state, out.data.reason, out.data.plan, out.data.reference, seen.subs.length, seen.lifetimes.length], ["not_found", null, null, null, 0, 0]);
    assert.deepEqual(seen.warns, ["billing.activation_foreign_checkout"]);
    // Owned through the row's provider customer instead of our reference.
    const customerId = foreign.memory.state.checkouts.get(foreign.sessionId)!.customerId!;
    const linked = deps({ ...foreign.row, billingCustomerId: customerId }, foreign.memory);
    assert.equal((await resolveActivation(viewer, { checkout_id: foreign.sessionId }, opts, linked.d)).data.state, "active");
    // The row's pending checkout id, but the provider does not know it (BillingProviderError not_found): not_found.
    const { row, memory, sessionId } = await world();
    const gone: BillingProvider = { ...memory, retrieveCheckout: async () => Promise.reject(new BillingProviderError("no such checkout", "not_found")) };
    const unknown = deps(row, gone);
    const u = await resolveActivation(viewer, { checkout_id: sessionId }, opts, unknown.d);
    assert.deepEqual([u.data.state, u.data.plan, u.providerCalled, unknown.seen.subs.length], ["not_found", null, true, 0]);
    // Any other provider failure on a poll stays the silent pending.
    const down: BillingProvider = { ...memory, retrieveCheckout: async () => Promise.reject(new BillingProviderError("down", "unavailable")) };
    assert.equal((await resolveActivation(viewer, { checkout_id: sessionId }, opts, deps(row, down).d)).data.state, "pending");
  });

  it("tester F2 (975dac41): a made-up checkout_id is not_found at once — first paint too — with no plan, price or reference, and no provider call", async () => {
    // Member A: entitled monthly, an abandoned lifetime checkout on the row (the "upgrading" path).
    const member = viewerFixture();
    const { row, memory } = await world({ productKey: "lifetime" });
    for (const provider of [false, true]) {
      const { d, seen } = deps(row, memory);
      const before = memory.state.calls.length;
      const out = await resolveActivation(member, { checkout_id: "bogus123" }, { provider, now: NOW }, d);
      assert.equal(out.data.state, "not_found", `provider: ${provider}`);
      assert.deepEqual([out.data.reason, out.data.plan, out.data.reference, out.data.trial.chargeDate, out.data.waitedMs], [null, null, null, null, 0]);
      assert.deepEqual([out.providerCalled, seen.limits, memory.state.calls.length - before], [false, 0, 0], "no limiter, no provider call (M4)");
    }
    // A viewer who is not entitled, with a pending checkout of their own: same answer, also on Check Again.
    const own = await world({ paid: true });
    for (const params of [{ checkout_id: "bogus123" }, { checkout_id: "bogus123", force: "1" as const }]) {
      const { d } = deps(own.row, own.memory);
      const before = own.memory.state.calls.length;
      const out = await resolveActivation(viewer, params, opts, d);
      assert.deepEqual([out.data.state, out.providerCalled, own.memory.state.calls.length - before], ["not_found", false, 0], JSON.stringify(params));
    }
    // A recorded decline does not turn a made-up id into "Card wasn't accepted".
    const declined = deps({ ...own.row, lastPaymentFailedAt: new Date(PENDING_AT.getTime() + 1) }, own.memory);
    assert.equal((await resolveActivation(viewer, { checkout_id: "bogus123" }, opts, declined.d)).data.state, "not_found");
    // No checkout on the row at all (none started, or cleared a day later): not_found.
    const none = deps({ ...own.row, pendingCheckoutSessionId: null, pendingCheckoutPlan: null, pendingCheckoutAt: null }, own.memory);
    assert.equal((await resolveActivation(viewer, { checkout_id: own.sessionId }, { provider: false, now: NOW }, none.d)).data.state, "not_found");
  });

  it("tester F2: a real return still ends active — the row's own checkout is looked up; after the fan-out cleared it, the entitled early return", async () => {
    const own = await world({ paid: true });
    const { d } = deps(own.row, own.memory);
    assert.equal((await resolveActivation(viewer, { checkout_id: own.sessionId }, opts, d)).data.state, "active");
    // The webhook won: entitled, pending cleared (CLEAR_PENDING_SQL) → active from the database, no provider call.
    const member = viewerFixture();
    const cleared = deps({ ...own.row, pendingCheckoutSessionId: null, pendingCheckoutPlan: null, pendingCheckoutAt: null }, own.memory);
    const out = await resolveActivation(member, { checkout_id: own.sessionId }, opts, cleared.d);
    assert.deepEqual([out.data.state, out.via, out.providerCalled], ["active", "db", false]);
  });

  it("tester F1 (293eb2ee): an entitled member with a made-up checkout_id is 'already a member' (reason already_member), never a thanked purchase; no provider call", async () => {
    const member = viewerFixture();
    // Pool C: entitled, no checkout ever (no pending, no last checkout).
    const none = deps(
      { email: "c@example.test", billingCustomerId: null, subscriptionProductId: null, planInterval: "month", pendingCheckoutSessionId: null, pendingCheckoutPlan: null, pendingCheckoutAt: null, trialOfferedAt: null, lastPaymentFailedAt: null, lastCheckoutSessionId: null },
      null,
    );
    for (const provider of [false, true]) {
      const out = await resolveActivation(member, { checkout_id: "bogus123" }, { provider, now: NOW }, none.d);
      assert.deepEqual([out.data.state, out.data.reason, out.providerCalled], ["active", "already_member", false]);
    }
    assert.equal(none.seen.limits, 0, "no limiter, no provider");
    // The member's own checkout that activated (the fan-out cleared the pending one; the last one stays): a real return.
    const own = await world({ paid: true });
    const cleared = deps({ ...own.row, pendingCheckoutSessionId: null, pendingCheckoutPlan: null, pendingCheckoutAt: null, lastCheckoutSessionId: own.sessionId }, own.memory);
    const back = await resolveActivation(member, { checkout_id: own.sessionId }, opts, cleared.d);
    assert.deepEqual([back.data.state, back.data.reason], ["active", null]);
    // Still pending on the row (the webhook not in yet, the viewer already entitled by it): their own checkout too.
    const pending = deps({ ...own.row, lastCheckoutSessionId: own.sessionId }, own.memory);
    assert.equal((await resolveActivation(member, { checkout_id: own.sessionId }, opts, pending.d)).data.reason, null);
  });

  it("ownsCheckout: our reference, or the row's provider customer; never a null on both sides", () => {
    assert.equal(ownsCheckout({ customerRef: REF, customerId: null }, { ref: REF }, { billingCustomerId: null }), true);
    assert.equal(ownsCheckout({ customerRef: "x", customerId: "cus_1" }, { ref: REF }, { billingCustomerId: "cus_1" }), true);
    assert.equal(ownsCheckout({ customerRef: null, customerId: null }, { ref: REF }, { billingCustomerId: null }), false);
    assert.equal(ownsCheckout({ customerRef: "x", customerId: "cus_2" }, { ref: REF }, { billingCustomerId: "cus_1" }), false);
  });

  it("the checkout states: failed → failed {declined}; expired → failed {cancelled}; open / processing → pending", async () => {
    const { row, memory, sessionId } = await world();
    const withState = (state: "failed" | "expired" | "open" | "processing"): BillingProvider => ({
      ...memory,
      retrieveCheckout: async (id) => ({ ...(await memory.retrieveCheckout(id)), state }),
    });
    const f = await resolveActivation(viewer, { checkout_id: sessionId }, opts, deps(row, withState("failed")).d);
    assert.deepEqual([f.data.state, f.data.reason], ["failed", "declined"]);
    const e = await resolveActivation(viewer, {}, opts, deps(row, withState("expired")).d);
    assert.deepEqual([e.data.state, e.data.reason], ["failed", "cancelled"]);
    for (const state of ["open", "processing"] as const) {
      assert.equal((await resolveActivation(viewer, {}, opts, deps(row, withState(state)).d)).data.state, "pending", state);
    }
  });

  it("tester F3 (6c9fb11e): the pending reason says what the provider said — null before it was asked, unpaid for an open checkout, processing once submitted", async () => {
    const { row: base, memory, sessionId } = await world({ productKey: "yearly" });
    const row: ActivationRow = { ...base, pendingCheckoutUrl: "https://pay.example.invalid/checkout/chk_A" };
    const withState = (state: "open" | "processing"): BillingProvider => ({ ...memory, retrieveCheckout: async (id) => ({ ...(await memory.retrieveCheckout(id)), state }) });
    // The RSC first paint (provider: false): nobody asked the provider, so nothing is claimed (no reason, no resume link).
    for (const params of [{ checkout_id: sessionId }, {}]) {
      const first = await resolveActivation(viewer, params, { provider: false, now: NOW }, deps(row, withState("open")).d);
      assert.deepEqual([first.data.state, first.data.reason, first.data.resumeUrl, first.providerCalled], ["pending", null, null, false], JSON.stringify(params));
    }
    // Account D: the checkout was abandoned at the card form (provider status open), with or without the return's id.
    for (const params of [{ checkout_id: sessionId }, {}]) {
      const open = await resolveActivation(viewer, params, opts, deps(row, withState("open")).d);
      // The provider's own page of the open checkout (preferred to the row's stored copy of it).
      assert.deepEqual([open.data.state, open.data.reason, open.data.resumeUrl, open.providerCalled], ["pending", "unpaid", `https://pay.memory.invalid/${sessionId}`, true], JSON.stringify(params));
    }
    // Tester ff067f6b: an open checkout older than the 30-minute reuse window still offers Finish Checkout while the
    // provider reports it open and not expired — the page the provider itself returns (its checkouts live 24 h).
    const old = { ...row, pendingCheckoutAt: new Date(NOW.getTime() - PENDING_CHECKOUT_TTL_MS - 1) };
    const live = (over: { url?: string | null; expiresAt?: Date | null }): BillingProvider => ({ ...memory, retrieveCheckout: async (id) => ({ ...(await memory.retrieveCheckout(id)), state: "open", ...over }) });
    const later = await resolveActivation(viewer, {}, opts, deps(old, live({ url: "https://pay.example.invalid/checkout/polar_c_A", expiresAt: new Date(NOW.getTime() + 3_600_000) })).d);
    assert.deepEqual([later.data.reason, later.data.resumeUrl], ["unpaid", "https://pay.example.invalid/checkout/polar_c_A"]);
    // Past its expiry (the provider's status not flipped yet): expired, the plans instead.
    const over = await resolveActivation(viewer, {}, opts, deps(old, live({ url: "https://pay.example.invalid/checkout/polar_c_A", expiresAt: new Date(NOW.getTime() - 1) })).d);
    assert.deepEqual([over.data.state, over.data.reason, over.data.resumeUrl], ["failed", "cancelled", null]);
    // The provider gave no page: the row's stored one within the reuse window only.
    const stale = await resolveActivation(viewer, {}, opts, deps(old, live({ url: null, expiresAt: null })).d);
    assert.deepEqual([stale.data.reason, stale.data.resumeUrl], ["unpaid", null]);
    const unsafe = await resolveActivation(viewer, {}, opts, deps(old, live({ url: "javascript:alert(1)", expiresAt: null })).d);
    assert.equal(unsafe.data.resumeUrl, null);
    // Only an http(s) page is ever handed back.
    const odd = await resolveActivation(viewer, {}, opts, deps({ ...row, pendingCheckoutUrl: "javascript:alert(1)" }, live({ url: null, expiresAt: null })).d);
    assert.equal(odd.data.resumeUrl, null);
    // Pay clicked, outcome not known yet (provider "confirmed" → processing): the only honest "confirming".
    const busy = await resolveActivation(viewer, {}, opts, deps(row, withState("processing")).d);
    assert.deepEqual([busy.data.state, busy.data.reason, busy.data.resumeUrl], ["pending", "processing", null]);
    // Paid at the provider but nothing applied yet (no subscription to read): processing too.
    const paid = await world({ paid: true });
    const unapplied = deps(paid.row, paid.memory, { outcome: { status: "unmatched", changed: false } });
    assert.deepEqual(
      [(await resolveActivation(viewer, { checkout_id: paid.sessionId }, opts, unapplied.d)).data.reason],
      ["processing"],
    );
    // Throttled, provider down or budget spent: not asked → no reason (neutral wording).
    assert.equal((await resolveActivation(viewer, {}, opts, deps(row, withState("open"), { allow: false }).d)).data.reason, null);
    const down: BillingProvider = { ...memory, retrieveCheckout: async () => Promise.reject(new BillingProviderError("down", "unavailable")) };
    assert.equal((await resolveActivation(viewer, {}, opts, deps(row, down).d)).data.reason, null);
    // A recorded decline still wins over an open checkout (the declined card stays on the provider page).
    const declined = await resolveActivation(viewer, {}, opts, deps({ ...row, lastPaymentFailedAt: new Date(PENDING_AT.getTime() + 1) }, withState("open")).d);
    assert.deepEqual([declined.data.state, declined.data.reason, declined.data.resumeUrl], ["failed", "declined", null]);
  });

  it("lifetime: a paid lifetime checkout → applyLifetimeOrder → active with plan {interval: null, lifetime: true}", async () => {
    const { row, memory, sessionId } = await world({ productKey: "lifetime", paid: true });
    const { d, seen } = deps(row, memory);
    const out = await resolveActivation(viewer, { checkout_id: sessionId }, opts, d);
    assert.deepEqual([out.data.state, out.via, seen.lifetimes.length, seen.subs.length], ["active", "self_heal", 1, 0]);
    assert.equal(seen.lifetimes[0]!.orderId, memory.state.checkouts.get(sessionId)!.orderId);
    assert.deepEqual(out.data.plan, { interval: null, priceCents: 20000, lifetime: true });
    assert.equal(out.data.reference, "ord_L1FE…01");
    // While it is on its way: the plan being bought, no charge date.
    const waiting = await resolveActivation(viewer, {}, { provider: false, now: NOW }, deps(row, memory).d);
    assert.deepEqual([waiting.data.state, waiting.data.plan, waiting.data.trial.chargeDate], ["pending", { interval: null, priceCents: 20000, lifetime: true }, null]);
  });

  it("a subscriber's lifetime return waits for the lifetime grant (entitled, but the row is not lifetime yet)", async () => {
    const member = viewerFixture();
    const { row, memory, sessionId } = await world({ productKey: "lifetime", paid: true });
    // Before the wait: pending (the plan being bought), never the subscription's "active".
    const first = await resolveActivation(member, { checkout_id: sessionId }, { provider: false, now: NOW }, deps(row, memory).d);
    assert.deepEqual([first.data.state, first.data.plan?.lifetime], ["pending", true]);
    const { d, seen } = deps(row, memory);
    const out = await resolveActivation(member, { checkout_id: sessionId }, opts, d);
    assert.deepEqual([out.data.state, seen.lifetimes.length], ["active", 1]);
    // Granted already (the webhook won): active from the database.
    const granted = await resolveActivation(member, { checkout_id: sessionId }, opts, deps({ ...row, planInterval: "lifetime" }, memory).d);
    assert.deepEqual([granted.via, granted.providerCalled], ["db", false]);
    // A subscription return of an entitled viewer is active from the database too (one statement, no provider).
    const subRet = await world({ paid: true });
    const plain = await resolveActivation(member, { checkout_id: subRet.sessionId }, opts, deps(subRet.row, subRet.memory).d);
    assert.deepEqual([plain.data.state, plain.via, plain.providerCalled], ["active", "db", false]);
  });

  it("a provider failure is silent on a poll and a 502 upstream_unavailable {provider: billing, kind} on Check Again (force=1)", async () => {
    const { row, memory, sessionId } = await world({ paid: true });
    (memory as MemoryProvider).failNext("retrieveCheckout", "timeout");
    const polled = deps(row, memory);
    assert.equal((await resolveActivation(viewer, { checkout_id: sessionId }, opts, polled.d)).data.state, "pending");
    assert.equal(polled.seen.warns.length, 1);
    memory.failNext("retrieveCheckout", "timeout");
    const forced = deps(row, memory);
    await assert.rejects(resolveActivation(viewer, { checkout_id: sessionId, force: "1" }, opts, forced.d), (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, "upstream_unavailable");
      assert.deepEqual(err.details, { provider: "billing", kind: "timeout" });
      return true;
    });
    assert.deepEqual(forced.seen.forced, [true], "force asks its own bucket (security review M4)");
    memory.failNext("ordersOfCheckout", "unavailable");
    await assert.rejects(resolveActivation(viewer, { force: "1" }, opts, deps(row, memory).d), (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.deepEqual(err.details, { provider: "billing", kind: "error" });
      return true;
    });
    assert.ok(new BillingProviderError("x", "timeout") instanceof Error);
  });

  it("security review M4: force=1 is rate-limited too (its own bucket); a throttled Check Again answers the stored state, no provider call", async () => {
    const { row, memory } = await world({ paid: true });
    const throttled = deps(row, memory, { allow: false });
    const before = memory.state.calls.length;
    const out = await resolveActivation(viewer, { force: "1" }, opts, throttled.d);
    assert.deepEqual([out.data.state, out.providerCalled, throttled.seen.forced], ["pending", false, [true]]);
    assert.equal(memory.state.calls.length, before, "no provider call");
  });

  it("security review M4: only the row's own pending checkout is asked about; any other checkout_id is refused before any provider call", async () => {
    // Another paid checkout of this same member (a second tab), or any id at all: not the one the row recorded.
    const { row, memory } = await world({ paid: true });
    const other = await memory.createCheckout({
      productKey: "monthly", productId: memory.productId("monthly")!, customerRef: REF, customerId: null, email: "knight.owl@gmail.com",
      name: null, metadata: {}, trial: true, successUrl: "https://x.test/a", returnUrl: "https://x.test/b", theme: "system",
    });
    memory.pay(other.sessionId);
    for (const params of [{ checkout_id: other.sessionId }, { checkout_id: other.sessionId, force: "1" as const }, { checkout_id: "chk_anything" }]) {
      const { d, seen } = deps(row, memory);
      const before = memory.state.calls.length;
      const out = await resolveActivation(viewer, params, opts, d);
      // Tester F2: answered "not found" (the page keeps listening quietly, so a second tab's webhook still lands).
      assert.deepEqual([out.data.state, out.providerCalled, seen.subs.length, seen.limits], ["not_found", false, 0, 0], JSON.stringify(params));
      assert.equal(memory.state.calls.length, before, `${JSON.stringify(params)}: no provider call`);
      assert.deepEqual(seen.warns, ["billing.activation_unknown_checkout"]);
    }
    // No pending checkout on the row: nothing of ours to ask about.
    const none = deps({ ...row, pendingCheckoutSessionId: null, pendingCheckoutAt: null }, memory);
    const before = memory.state.calls.length;
    assert.equal((await resolveActivation(viewer, { checkout_id: other.sessionId, force: "1" }, opts, none.d)).data.state, "not_found");
    assert.equal(memory.state.calls.length, before);
  });

  it("security review M4: the global provider budget spent → pending on a poll, the 429 on Check Again; nothing written", async () => {
    const { row, memory, sessionId } = await world({ paid: true });
    const spent = new ApiError("rate_limited", { retryAfterSec: 7, details: { bucket: "billing-provider-calls" } });
    const denied = { ...memory, retrieveCheckout: async () => Promise.reject(spent) } as BillingProvider;
    const polled = deps(row, denied);
    const out = await resolveActivation(viewer, { checkout_id: sessionId }, opts, polled.d);
    assert.deepEqual([out.data.state, polled.seen.subs.length], ["pending", 0]);
    await assert.rejects(resolveActivation(viewer, { checkout_id: sessionId, force: "1" }, opts, deps(row, denied).d), (e: unknown) => e === spent);
  });

  it("billing not configured (or an unsafe config): pending on a poll, 503 not_configured on Check Again", async () => {
    const { row, sessionId } = await world();
    assert.equal((await resolveActivation(viewer, { checkout_id: sessionId }, opts, deps(row, null).d)).data.state, "pending");
    await assert.rejects(resolveActivation(viewer, { checkout_id: sessionId, force: "1" }, opts, deps(row, null).d), (e: unknown) => e instanceof ApiError && e.code === "not_configured");
    const unsafe = deps(row, null, {
      provider: () => {
        throw new BillingConfigError("sandbox server in production");
      },
    });
    await assert.rejects(resolveActivation(viewer, { force: "1" }, opts, unsafe.d), (e: unknown) => e instanceof ApiError && e.code === "not_configured");
    assert.deepEqual(unsafe.seen.warns, ["billing.provider_config_refused"]);
  });

  it("pending data: the trial this checkout offered gives chargeDate = pendingCheckoutAt + 7 d; the plan from pendingCheckoutPlan", async () => {
    const { row, memory } = await world({ productKey: "yearly" });
    const out = await resolveActivation(viewer, {}, { provider: false, now: NOW }, deps({ ...row, pendingCheckoutSessionId: "chk_1234567890" }, memory).d);
    assert.deepEqual(out.data.trial, { active: false, endsAt: null, chargeDate: "2026-11-12T12:00:00.000Z" });
    assert.deepEqual(out.data.plan, { interval: "year", priceCents: 5000, lifetime: false });
    assert.equal(out.data.emailMasked, "k•••@gmail.com");
    assert.equal(out.data.reference, "chk_1234…90");
    const paid = await resolveActivation(viewer, {}, { provider: false, now: NOW }, deps({ ...row, trialOfferedAt: null }, memory).d);
    assert.equal(paid.data.trial.chargeDate, null);
    const none = await resolveActivation(viewer, {}, { provider: false, now: NOW }, deps(null, memory).d);
    assert.deepEqual([none.data.state, none.data.waitedMs, none.data.plan], ["pending", 0, null]);
  });
});

describe("maskEmail / shortReference", () => {
  it("masks to the first character and the domain; shortens ids to 8 + … + 2", () => {
    assert.equal(maskEmail("knight@gmail.com"), "k•••@gmail.com");
    assert.equal(maskEmail("nope"), null);
    assert.equal(maskEmail(null), null);
    assert.equal(shortReference("sub_8F2KXQ9PQ1"), "sub_8F2K…Q1");
    assert.equal(shortReference("sub_short"), "sub_short");
    assert.equal(shortReference(undefined), null);
  });
});
