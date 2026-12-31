// Phase-04 plan 7.5.1, 8.4, 12.3 ("Checkout: trial for an eligible user, none for a ledger hit (email), none for a
// verified-handle hit, still offered for an unverified-handle hit; onboardingStep advanced only for source:
// onboarding; return URL per source") at the logic level, against the in-memory billing provider (the neutral
// interface; no real provider, no Postgres), plus the lifetime rules (docs/decisions.md "Billing provider"). The SQL
// runs on Postgres in test/api/billing.contract.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "@/lib/api/api-error";
import { viewerFixture } from "@/test/helpers/route-harness";
import { isConsentExempt, parseEvent } from "@repo/analytics";
import { PAYMENT_UPDATE_PATH, checkoutStartedProps, startCheckout, type CheckoutDeps, type CheckoutRecord, type CheckoutStartedProps, type CheckoutUser } from "./checkout";
import { createMemoryProvider } from "./providers/memory";
import { BillingConfigError, BillingProviderError, type BillingProvider, type CheckoutInput, type CheckoutSnapshot, type SubscriptionSnapshot } from "./providers/types";
import { enforcedHashes, type LedgerHandle } from "./trial-ledger";

const NOW = new Date("2026-11-05T12:00:00.000Z");
const PEPPER = "checkout-test-pepper-0123456789abcdef";
const nonMember = viewerFixture({
  entitlement: { member: false, entitled: false, state: "none", status: null, planKey: null, interval: null, priceCents: null, trial: { eligible: true } },
  billing: { billingCustomerId: null, subscriptionId: null },
});
const subscriber = viewerFixture();

function user(over: Partial<CheckoutUser> = {}): CheckoutUser {
  return {
    email: "fresh@example.test",
    name: "Fresh Player",
    trialStartedAt: null,
    trialEndsAt: null,
    subscriptionId: null,
    subscriptionStatus: null,
    billingCustomerId: null,
    planInterval: null,
    handles: [],
    ...over,
  };
}

const CHECKOUT_URL = "https://pay.example.invalid/chk_1";

type Seen = {
  sessions: CheckoutInput[];
  records: CheckoutRecord[];
  reuses: { userId: bigint; source: string; at: Date }[];
  lists: string[];
  retrieves: string[];
  hits: string[];
  warns: string[];
};

function checkout(state: CheckoutSnapshot["state"], id = "chk_first"): CheckoutSnapshot {
  return { sessionId: id, state, customerId: null, customerRef: null, productId: null, metadata: {}, subscriptionId: null, orderId: null, providerTime: null };
}

function sub(status: SubscriptionSnapshot["status"]): SubscriptionSnapshot {
  return {
    subscriptionId: "sub_1", customerId: "cus_1", customerRef: null, customerEmail: null, productId: "mem_monthly", status, providerStatus: status,
    currentPeriodEnd: null, currentPeriodStart: null, cancelAtPeriodEnd: false, createdAt: null, endedAt: null, interval: "month", trial: null,
    providerTime: null, metadata: {},
  };
}

/**
 * The in-memory provider with the checkout methods observed (and overridable). Ledger: a set of email hashes and
 * handle hashes, probed exactly like LEDGER_PROBE_SQL (email OR verified handles).
 */
function deps(
  u: CheckoutUser | null,
  options: Partial<CheckoutDeps> & { ledger?: { emails?: string[]; handles?: string[] }; api?: Partial<BillingProvider> | null } = {},
) {
  const { ledger, api: apiOver, ...over } = options;
  const seen: Seen = { sessions: [], records: [], reuses: [], lists: [], retrieves: [], hits: [], warns: [] };
  const memory = createMemoryProvider();
  const provider: BillingProvider = {
    ...memory,
    createCheckout: async (input) => (seen.sessions.push(input), { sessionId: "chk_1", checkoutUrl: CHECKOUT_URL }),
    listSubscriptions: async (id) => (seen.lists.push(id), []),
    retrieveCheckout: async (id) => (seen.retrieves.push(id), checkout("open", id)),
    ...apiOver,
  };
  const d: CheckoutDeps = {
    readUser: async () => u,
    provider: () => (apiOver === null ? null : provider),
    checkLedger: async ({ email, handles }) => {
      const { emailHash, handleHashes } = enforcedHashes(email, handles, PEPPER);
      if (ledger?.emails?.includes(emailHash)) return { hit: true, kind: "email" };
      if (handleHashes.some((h) => ledger?.handles?.includes(h))) return { hit: true, kind: "handle" };
      return { hit: false, kind: null };
    },
    onboardingV3: async () => true,
    record: async (r) => void seen.records.push(r),
    recordReuse: async (r) => void seen.reuses.push(r),
    origin: () => "https://dev.example.test",
    ledgerHit: (kind) => void seen.hits.push(kind),
    warn: (m) => void seen.warns.push(m),
    ...over,
  };
  return { d, seen };
}

const body = (over: Partial<Parameters<typeof startCheckout>[1]> = {}) => ({ plan: "monthly" as const, source: "pricing" as const, ...over });

async function rejectsWith(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (err: unknown) => err instanceof ApiError && err.code === code);
}

describe("startCheckout", () => {
  it("an eligible user gets the 7-day trial, chargeDate = now + 7 d, a session with the users-row email, our reference and metadata", async () => {
    const { d, seen } = deps(user());
    const out = await startCheckout(nonMember, body(), NOW, d);
    assert.deepEqual(out, {
      checkoutUrl: CHECKOUT_URL,
      sessionId: "chk_1",
      plan: "monthly",
      trial: true,
      chargeDate: "2026-11-12T12:00:00.000Z",
      priceCents: 500,
      currency: "USD",
      interval: "month",
    });
    const s = seen.sessions[0]!;
    assert.deepEqual(
      [s.productKey, s.productId, s.customerRef, s.customerId, s.email, s.name, s.trial, s.theme],
      ["monthly", "mem_monthly", "cviewer00000000000000000000", null, "fresh@example.test", "Fresh Player", true, "system"],
    );
    // Minimisation: no Clerk id in the provider's metadata.
    assert.deepEqual(s.metadata, { userRef: "cviewer00000000000000000000", plan: "monthly", trial: "yes", source: "pricing" });
    // regression: D5: Clerk's placeholder never reaches the provider (it locks the checkout's name to what we send).
    const anon = deps({ ...user(), name: "Anonymous User" });
    await startCheckout(nonMember, body(), NOW, anon.d);
    assert.equal(anon.seen.sessions[0]!.name, null);
    assert.deepEqual(seen.records, [
      { userId: 1n, sessionId: "chk_1", plan: "monthly", at: NOW, source: "pricing", trial: true, checkoutUrl: CHECKOUT_URL },
    ]);
    assert.deepEqual(seen.lists, [], "no provider customer: no live guard call");
  });

  it("the success URL carries no provider parameter and the back link is allow-listed on our origin", async () => {
    const { d, seen } = deps(user());
    await startCheckout(nonMember, body({ source: "paywall", returnPath: "/review/cabc" }), NOW, d);
    const success = new URL(seen.sessions[0]!.successUrl);
    assert.deepEqual([...success.searchParams.keys()].sort(), ["checkout", "plan", "redirect_url", "source"]);
    assert.equal(seen.sessions[0]!.returnUrl, "https://dev.example.test/pricing?plan=monthly");
    const onb = deps(user());
    await startCheckout(nonMember, body({ source: "onboarding", plan: "yearly" }), NOW, onb.d);
    assert.equal(onb.seen.sessions[0]!.returnUrl, "https://dev.example.test/onboarding/plan?plan=yearly");
  });

  it("a ledger hit on the email (a +tag does not dodge it): no trial, the fraud signal fires", async () => {
    const { emailHash } = enforcedHashes("fresh@example.test", [], PEPPER);
    const { d, seen } = deps(user({ email: "Fresh+again@Example.test" }), { ledger: { emails: [emailHash] } });
    const out = await startCheckout(nonMember, body(), NOW, d);
    assert.equal(out.trial, false);
    assert.equal(out.chargeDate, null);
    assert.equal(seen.sessions[0]!.trial, false);
    assert.equal(seen.sessions[0]!.metadata.trial, "no");
    assert.deepEqual(seen.hits, ["email"]);
  });

  it("a verified handle in the ledger denies the trial; an unverified one never does (D4-10)", async () => {
    const lichess: LedgerHandle = { provider: "lichess", usernameLower: "knightowl88", verified: true };
    const chesscom: LedgerHandle = { provider: "chesscom", usernameLower: "knightowl_88", verified: false };
    const ledgerHandles = [...enforcedHashes("x@y.z", [lichess], PEPPER).handleHashes];
    // The unverified handle's hash is in the ledger too (written by the trial ledger's record path), with the u: prefix.
    const { handleHash } = await import("./trial-ledger");
    ledgerHandles.push(handleHash("chesscom", "knightowl_88", false, PEPPER));
    const verified = deps(user({ handles: [lichess] }), { ledger: { handles: ledgerHandles } });
    assert.equal((await startCheckout(nonMember, body(), NOW, verified.d)).trial, false);
    assert.deepEqual(verified.seen.hits, ["handle"]);
    const unverified = deps(user({ handles: [chesscom] }), { ledger: { handles: ledgerHandles } });
    assert.equal((await startCheckout(nonMember, body(), NOW, unverified.d)).trial, true);
    assert.deepEqual(unverified.seen.hits, []);
  });

  it("a row that already trialled or subscribed: no trial and no ledger probe", async () => {
    let probes = 0;
    const { d } = deps(user({ trialStartedAt: new Date("2026-01-01T00:00:00Z") }), {
      checkLedger: async () => (probes++, { hit: false, kind: null }),
    });
    assert.equal((await startCheckout(nonMember, body(), NOW, d)).trial, false);
    assert.equal(probes, 0);
  });

  it("the return URL by source: onboarding (v3 on) → /onboarding/activating, else /checkout/activating", async () => {
    const onb = deps(user());
    await startCheckout(nonMember, body({ source: "onboarding" }), NOW, onb.d);
    assert.equal(new URL(onb.seen.sessions[0]!.successUrl).pathname, "/onboarding/activating");
    const legacyOnb = deps(user(), { onboardingV3: async () => false });
    await startCheckout(nonMember, body({ source: "onboarding", returnPath: "/onboarding?plan=monthly" }), NOW, legacyOnb.d);
    const legacyUrl = new URL(legacyOnb.seen.sessions[0]!.successUrl);
    assert.equal(legacyUrl.pathname, "/checkout/activating");
    assert.equal(legacyUrl.searchParams.get("redirect_url"), "/onboarding?plan=monthly");
    assert.equal(legacyOnb.seen.sessions[0]!.returnUrl, "https://dev.example.test/onboarding?plan=monthly");
    const paywall = deps(user());
    await startCheckout(nonMember, body({ source: "paywall", returnPath: "/review/cabc", plan: "yearly", theme: "dark" }), NOW, paywall.d);
    const url = new URL(paywall.seen.sessions[0]!.successUrl);
    assert.equal(url.origin, "https://dev.example.test");
    assert.equal(url.pathname, "/checkout/activating");
    assert.equal(url.searchParams.get("redirect_url"), "/review/cabc");
    assert.equal(url.searchParams.get("plan"), "yearly");
    assert.equal(paywall.seen.sessions[0]!.theme, "dark");
    assert.equal(paywall.seen.records[0]!.source, "paywall");
  });

  it("an entitled viewer → 409 already_subscribed for monthly / yearly, before any read", async () => {
    let reads = 0;
    const { d } = deps(user(), { readUser: async () => (reads++, user()) });
    await rejectsWith(startCheckout(subscriber, body(), NOW, d), "already_subscribed");
    await rejectsWith(startCheckout(subscriber, body({ plan: "yearly" }), NOW, d), "already_subscribed");
    assert.equal(reads, 0);
  });

  it("lifetime: no trial (never trialOfferedAt), no ledger probe, chargeDate and interval null, the lifetime product", async () => {
    let probes = 0;
    const { d, seen } = deps(user(), { checkLedger: async () => (probes++, { hit: false, kind: null }) });
    const out = await startCheckout(nonMember, body({ plan: "lifetime" }), NOW, d);
    assert.deepEqual(out, { checkoutUrl: CHECKOUT_URL, sessionId: "chk_1", plan: "lifetime", trial: false, chargeDate: null, priceCents: 20000, currency: "USD", interval: null });
    const s = seen.sessions[0]!;
    assert.deepEqual([s.productKey, s.productId, s.trial, s.metadata.trial, s.metadata.plan], ["lifetime", "mem_lifetime", false, "no", "lifetime"]);
    assert.equal(s.returnUrl, "https://dev.example.test/pricing");
    assert.equal(new URL(s.successUrl).searchParams.get("plan"), "lifetime");
    assert.deepEqual([seen.records[0]!.plan, seen.records[0]!.trial], ["lifetime", false], "trial false: CHECKOUT_RECORD_SQL keeps trialOfferedAt");
    assert.equal(probes, 0);
  });

  it("tester 6c9fb11e F2: lifetime from the onboarding plan step: no trial, returns to /onboarding/activating with plan=lifetime, the step moves to ACTIVATING", async () => {
    const { d, seen } = deps(user());
    const out = await startCheckout(nonMember, body({ plan: "lifetime", source: "onboarding" }), NOW, d);
    assert.deepEqual([out.plan, out.trial, out.chargeDate, out.interval], ["lifetime", false, null, null]);
    const s = seen.sessions[0]!;
    assert.deepEqual([s.productKey, s.trial, s.metadata.source], ["lifetime", false, "onboarding"]);
    const success = new URL(s.successUrl);
    assert.equal(success.pathname, "/onboarding/activating");
    assert.deepEqual([success.searchParams.get("checkout"), success.searchParams.get("plan")], ["success", "lifetime"]);
    assert.equal(new URL(s.returnUrl).pathname, "/onboarding/plan", "the provider's back link is the plan step");
    assert.deepEqual([seen.records[0]!.source, seen.records[0]!.plan], ["onboarding", "lifetime"], "CHECKOUT_RECORD_SQL moves onboardingStep to ACTIVATING for source onboarding");
  });

  it("an entitled subscriber may buy lifetime (no live guard: the grant cancels the subscription); a lifetime member may buy nothing", async () => {
    const row = user({ billingCustomerId: "cus_1", subscriptionId: "sub_1", subscriptionStatus: "active", planInterval: "month", trialStartedAt: new Date(0) });
    const ok = deps(row, { api: { listSubscriptions: async () => [sub("active")] } });
    const out = await startCheckout(subscriber, body({ plan: "lifetime" }), NOW, ok.d);
    assert.deepEqual([out.plan, out.trial, ok.seen.sessions[0]!.customerId], ["lifetime", false, "cus_1"]);
    assert.deepEqual(ok.seen.lists, [], "the live guard is for subscriptions only");
    const lifetimeRow = user({ billingCustomerId: "cus_1", subscriptionId: "ord_1", subscriptionStatus: "active", planInterval: "lifetime" });
    for (const plan of ["monthly", "yearly", "lifetime"] as const) {
      const t = deps(lifetimeRow);
      await rejectsWith(startCheckout(subscriber, body({ plan }), NOW, t.d), "already_subscribed");
      assert.equal(t.seen.sessions.length, 0, plan);
    }
    // A revoked lifetime (not entitled any more) may buy again.
    const revoked = deps({ ...lifetimeRow, subscriptionStatus: "cancelled" });
    assert.equal((await startCheckout(nonMember, body({ plan: "lifetime" }), NOW, revoked.d)).plan, "lifetime");
  });

  it("the live guard runs only for a customer with a non-terminal status: active → 409, on_hold / past_due → 402 with the portal path", async () => {
    const lapsed = user({ billingCustomerId: "cus_1", subscriptionId: "sub_old", subscriptionStatus: "expired", trialStartedAt: new Date(0) });
    const quiet = deps(lapsed, { api: { listSubscriptions: async () => [sub("active")] } });
    await startCheckout(nonMember, body(), NOW, quiet.d);
    assert.deepEqual(quiet.seen.lists, [], "terminal status: no provider call");
    assert.equal(quiet.seen.sessions[0]!.customerId, "cus_1");

    const pending = user({ billingCustomerId: "cus_1", subscriptionStatus: "on_hold", subscriptionId: "sub_1" });
    await rejectsWith(startCheckout(nonMember, body(), NOW, deps(pending, { api: { listSubscriptions: async () => [sub("active")] } }).d), "already_subscribed");
    for (const status of ["on_hold", "past_due"] as const) {
      await assert.rejects(startCheckout(nonMember, body(), NOW, deps(pending, { api: { listSubscriptions: async () => [sub(status)] } }).d), (err: unknown) => {
        assert.ok(err instanceof ApiError && err.code === "payment_update_required");
        assert.deepEqual(err.details, { portalUrl: PAYMENT_UPDATE_PATH });
        return true;
      });
    }
    const unreachable = deps(pending, {
      api: {
        listSubscriptions: async () => {
          throw new BillingProviderError("down", "unavailable", 503);
        },
      },
    });
    assert.equal((await startCheckout(nonMember, body(), NOW, unreachable.d)).sessionId, "chk_1", "a guard failure never blocks a checkout");
    assert.deepEqual(unreachable.seen.warns, ["billing.checkout_guard_unreachable"]);
  });

  it("regression: concurrent-paid-checkout (FIX-1): a checkout already paid in another tab blocks a second session; an open, failed or expired one does not", async () => {
    const pending = { pendingCheckoutSessionId: "chk_first", pendingCheckoutAt: new Date(NOW.getTime() - 60_000) };
    const lapsed = user({ trialStartedAt: new Date("2026-01-01T00:00:00Z"), subscriptionId: "sub_old", subscriptionStatus: "expired", billingCustomerId: "cus_1", ...pending });
    const paid = deps(lapsed, { api: { retrieveCheckout: async (id) => checkout("paid", id) } });
    await rejectsWith(startCheckout(nonMember, body(), NOW, paid.d), "already_subscribed");
    assert.equal(paid.seen.sessions.length, 0, "no second provider session, so no second charge");
    for (const state of ["open", "failed", "expired"] as const) {
      const asked: string[] = [];
      const open = deps(lapsed, { api: { retrieveCheckout: async (id) => (asked.push(id), checkout(state, id)) } });
      await startCheckout(nonMember, body(), NOW, open.d);
      assert.deepEqual(asked, ["chk_first"]);
      assert.equal(open.seen.sessions.length, 1, `retry after ${state}`);
    }
    // Older than the 30-minute pending window, or the provider unreachable: not asked / not blocking.
    const old = deps(user({ pendingCheckoutSessionId: "chk_old", pendingCheckoutAt: new Date(NOW.getTime() - 31 * 60_000) }), {
      api: { retrieveCheckout: async (id) => checkout("paid", id) },
    });
    await startCheckout(nonMember, body(), NOW, old.d);
    assert.equal(old.seen.sessions.length, 1);
    const down = deps(user(pending), { api: { retrieveCheckout: async () => Promise.reject(new BillingProviderError("t", "timeout")) } });
    await startCheckout(nonMember, body(), NOW, down.d);
    assert.deepEqual([down.seen.sessions.length, down.seen.warns], [1, ["billing.checkout_paid_guard_unreachable"]]);
  });

  it("a paid subscription session does not block a lifetime checkout; a paid lifetime session blocks everything", async () => {
    const at = new Date(NOW.getTime() - 60_000);
    const subPaid = user({ pendingCheckoutSessionId: "chk_sub", pendingCheckoutPlan: "monthly", pendingCheckoutAt: at, billingCustomerId: "cus_1" });
    const t = deps(subPaid, { api: { retrieveCheckout: async (id) => checkout("paid", id) } });
    assert.equal((await startCheckout(nonMember, body({ plan: "lifetime" }), NOW, t.d)).plan, "lifetime");
    const lifePaid = { ...subPaid, pendingCheckoutSessionId: "chk_life", pendingCheckoutPlan: "lifetime" };
    for (const plan of ["monthly", "lifetime"] as const) {
      await rejectsWith(startCheckout(nonMember, body({ plan }), NOW, deps(lifePaid, { api: { retrieveCheckout: async (id) => checkout("paid", id) } }).d), "already_subscribed");
    }
  });

  // regression: two-tab-trial (FIX-2, billing review round 2): a second tab opened a second trial session for the same
  // plan (no reuse of the open session, plan §3 row 190 / BIL-1), and the activation self-heal then replaced the first
  // trial with the second while nothing cancelled the first.
  it("a second checkout for the same plan within 30 min reuses the open session: same page, same trial, no new session", async () => {
    const at = new Date(NOW.getTime() - 60_000);
    const tabA = {
      pendingCheckoutSessionId: "chk_A",
      pendingCheckoutPlan: "monthly",
      pendingCheckoutUrl: "https://pay.example.invalid/session/chk_A",
      pendingCheckoutAt: at,
      trialOfferedAt: at,
    };
    for (const state of ["open", "processing"] as const) {
      const asked: string[] = [];
      const b = deps(user(tabA), { api: { retrieveCheckout: async (id) => (asked.push(id), checkout(state, id)) } });
      const out = await startCheckout(nonMember, body({ source: "onboarding" }), NOW, b.d);
      assert.deepEqual(asked, ["chk_A"], "one provider read");
      assert.equal(b.seen.sessions.length, 0, `no second session (${state})`);
      assert.deepEqual(b.seen.records, [], "the session's own record is kept (the window never extends itself)");
      assert.deepEqual(b.seen.reuses, [{ userId: nonMember.id, source: "onboarding", at: NOW }]);
      assert.equal(out.sessionId, "chk_A");
      assert.equal(out.checkoutUrl, tabA.pendingCheckoutUrl);
      assert.equal(out.plan, "monthly");
      assert.equal(out.trial, true, "the trial tab A offered");
      assert.equal(out.chargeDate, new Date(at.getTime() + 7 * 86_400_000).toISOString(), "counted from tab A's session");
    }
    // Tab A offered no trial (a ledger hit): the reuse says so too.
    const paidA = deps(user({ ...tabA, trialOfferedAt: null }));
    const noTrial = await startCheckout(nonMember, body(), NOW, paidA.d);
    assert.deepEqual([noTrial.sessionId, noTrial.trial, noTrial.chargeDate], ["chk_A", false, null]);
    // A lifetime session is reused for lifetime, never with a trial.
    const life = deps(user({ ...tabA, pendingCheckoutPlan: "lifetime" }));
    const again = await startCheckout(nonMember, body({ plan: "lifetime" }), NOW, life.d);
    assert.deepEqual([again.sessionId, again.trial, again.chargeDate, again.interval], ["chk_A", false, null, null]);
  });

  it("a new session instead when the product differs, the session failed or expired, it is older than 30 min, or its page is unknown", async () => {
    const at = new Date(NOW.getTime() - 60_000);
    const tabA = { pendingCheckoutSessionId: "chk_A", pendingCheckoutPlan: "monthly", pendingCheckoutUrl: "https://x.test/chk_A", pendingCheckoutAt: at, trialOfferedAt: at };
    const cases: [string, Partial<CheckoutUser>, CheckoutSnapshot["state"], "monthly" | "yearly" | "lifetime"][] = [
      ["the other plan", tabA, "open", "yearly"],
      ["lifetime after a monthly session", tabA, "open", "lifetime"],
      ["a failed session", tabA, "failed", "monthly"],
      ["an expired session", tabA, "expired", "monthly"],
      ["31 minutes old", { ...tabA, pendingCheckoutAt: new Date(NOW.getTime() - 31 * 60_000) }, "open", "monthly"],
      ["no stored page (a row from before m4r)", { ...tabA, pendingCheckoutUrl: null }, "open", "monthly"],
    ];
    for (const [name, over, state, plan] of cases) {
      const t = deps(user(over), { api: { retrieveCheckout: async (id) => checkout(state, id) } });
      const out = await startCheckout(nonMember, body({ plan }), NOW, t.d);
      assert.equal(t.seen.sessions.length, 1, name);
      assert.equal(out.sessionId, "chk_1", name);
      assert.equal(t.seen.records[0]!.checkoutUrl, CHECKOUT_URL, `${name}: the new page is stored`);
      assert.deepEqual(t.seen.reuses, [], name);
    }
  });

  it("billing not configured, no product id or an unsafe provider config → 503 not_configured {provider: billing}", async () => {
    await rejectsWith(startCheckout(nonMember, body(), NOW, deps(user(), { api: null }).d), "not_configured");
    await rejectsWith(startCheckout(nonMember, body({ plan: "lifetime" }), NOW, deps(user(), { api: { productId: (k) => (k === "lifetime" ? null : "x") } }).d), "not_configured");
    const refused = deps(user(), {
      provider: () => {
        throw new BillingConfigError("sandbox server in production");
      },
    });
    await assert.rejects(startCheckout(nonMember, body(), NOW, refused.d), (err: unknown) => {
      assert.ok(err instanceof ApiError && err.code === "not_configured");
      assert.deepEqual(err.details, { provider: "billing" });
      return true;
    });
    assert.deepEqual([refused.seen.records, refused.seen.warns], [[], ["billing.provider_config_refused"]]);
  });

  it("a provider failure on create → 502 upstream_unavailable {provider: billing, kind}, never the raw message, nothing recorded", async () => {
    for (const [err, kind] of [
      [new BillingProviderError("Request timed out.", "timeout"), "timeout"],
      [new BillingProviderError("Internal Server Error", "unavailable", 500), "error"],
      [new Error("socket hang up"), "error"],
    ] as const) {
      const { d, seen } = deps(user(), {
        api: {
          createCheckout: async () => {
            throw err;
          },
        },
      });
      await assert.rejects(startCheckout(nonMember, body(), NOW, d), (e: unknown) => {
        assert.ok(e instanceof ApiError);
        assert.equal(e.code, "upstream_unavailable");
        assert.deepEqual(e.details, { provider: "billing", kind });
        assert.ok(!e.message.includes(err.message));
        return true;
      });
      assert.deepEqual(seen.records, []);
    }
  });
});

// fix-r28: `checkout_started_server`, the consent-free checkout step of the funnel. Enums and a boolean only.
describe("checkout_started_server (fix-r28)", () => {
  const started = () => {
    const events: [CheckoutStartedProps, string][] = [];
    return { events, over: { started: (props: CheckoutStartedProps, viewer: { ref: string }) => void events.push([props, viewer.ref]) } };
  };

  it("a new session: source, plan, interval and the trial offer, under the member's ref; valid against the registry", async () => {
    const s = started();
    const { d } = deps(user(), s.over);
    await startCheckout(nonMember, body({ plan: "yearly", source: "paywall" }), NOW, d);
    assert.deepEqual(s.events, [[{ source: "paywall", plan: "yearly", plan_interval: "year", is_trial: true }, nonMember.ref]]);
    assert.equal(parseEvent("checkout_started_server", s.events[0]![0]).ok, true);
    assert.ok(isConsentExempt("checkout_started_server"));
  });

  it("lifetime: no interval, never a trial; a ledger hit: no trial", async () => {
    const s = started();
    await startCheckout(nonMember, body({ plan: "lifetime" }), NOW, deps(user(), s.over).d);
    assert.deepEqual(s.events[0]![0], { source: "pricing", plan: "lifetime", is_trial: false });
    assert.equal(parseEvent("checkout_started_server", s.events[0]![0]).ok, true);
    assert.deepEqual(checkoutStartedProps("monthly", "renew", false), { source: "renew", plan: "monthly", plan_interval: "month", is_trial: false });
  });

  it("a refused checkout sends nothing", async () => {
    const s = started();
    await rejectsWith(startCheckout(nonMember, body(), NOW, deps(user(), { ...s.over, api: null }).d), "not_configured");
    assert.deepEqual(s.events, []);
  });
});
