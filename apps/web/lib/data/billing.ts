// The activation read (phase-04 plan 8.5.1; BIL-2; D4-29, AP-06, AP-31; docs/decisions.md "Billing provider"). One DAL
// function backs both the RSC first paint of the activating pages (`{provider: false}`: the database only) and
// `GET /api/billing/activation` (`{provider: true}`), so the dehydrated query and the API body are the same shape
// (client-data-layer 2.3). The DAL never sets cookies; the route sets `rc_act` on `active`. It speaks only the
// provider-neutral interface (lib/billing/providers/types.ts).
//
//   1. entitled (the request's viewer) → active (no statement), unless this is the return of a subscriber's lifetime
//      purchase (a `checkout_id` in the URL, the row's pending checkout is `lifetime` and the row is not lifetime yet):
//      that one waits for the lifetime grant like any other activation;
//   2. read the billing columns (one statement);
//   2b. a URL `checkout_id` that is not the row's `pendingCheckoutSessionId` → `not_found` (tester F2, 975dac41: a
//      made-up id used to read as the row's pending plan, then "Your card was saved"). Database only, so the RSC first
//      paint answers it too and the page never flashes pending; no limiter, no provider call (M4). The page keeps
//      polling quietly: a second tab's genuine checkout turns `active` through the entitled early return (step 1);
//   3. a payment failure recorded after the pending checkout started → failed {declined};
//   4. the provider is asked only from the API (`provider: true`), only once the return has waited > 6 s, and only when
//      the per-user bucket allows it: PROVIDER_ACTIVATION_LIMIT (1 / 5 s) for a poll, PROVIDER_FORCE_ACTIVATION_LIMITS
//      (1 / 5 s and 6 / min) for `force=1` (security review M4: Check Again is limited too); a throttled request answers
//      the stored state. Only the row's own pending checkout is ever asked about (M4): a URL `checkout_id` that is not
//      the row's `pendingCheckoutSessionId` was answered in step 2b (a second tab's checkout then waits for its webhook).
//      The checkout must also be the viewer's at the provider: its customer's external id is our reference, or its
//      customer is the row's provider customer. A foreign checkout, or one the provider does not know (`not_found`),
//      is never acted on (`not_found`, a warn log, no write). Every provider call spends from the global budget
//      (lib/billing/provider-budget.ts): spent → pending on a poll, 429 on `force=1`. Then by the checkout's state:
//        - paid → the orders it created: a lifetime order → applyLifetimeOrder; else its subscription (the order's, else
//          the customer's primary one) → applySubscriptionSnapshot. Both are the webhook's own compare-and-set (event
//          time = the provider object's own time, never now()), so a self-heal and a late webhook agree; entitled →
//          active (the CAS's post-apply hook runs the same fan-out as the webhook);
//        - failed → failed {declined}; expired → failed {cancelled};
//        - open → pending {unpaid} (tester F3, 6c9fb11e: an abandoned checkout read "Your card was saved" forever),
//          with `resumeUrl` = the row's own stored provider page while it is reusable (PENDING_CHECKOUT_TTL_MS);
//        - processing (submitted, outcome not known), or paid but nothing applied yet → pending {processing}: the only
//          pending answer whose copy may speak of a card or a payment being confirmed;
//      a pending answer whose provider was not asked (first paint, < 6 s, throttled, budget spent, unreachable) has
//      no reason, and the pages word it neutrally ("waiting for the payment page");
//      a provider failure is `502 upstream_unavailable {provider: "billing", kind}` on `force=1` (Check Again), silent
//      otherwise; billing not configured is `503 not_configured` on `force=1`, pending otherwise;
//   5. otherwise pending.
// No URL parameter is ever proof of payment: only the provider's own checkout, read server-side.
import type { ActivationData, ActivationQuery } from "@repo/contracts/http/billing";
import { ACTIVATION_PROVIDER_AFTER_MS, PENDING_CHECKOUT_TTL_MS, PROVIDER_ACTIVATION_LIMIT, PROVIDER_FORCE_ACTIVATION_LIMITS } from "@repo/contracts/http/billing";
import type { Entitlement } from "@repo/contracts/http/me";
import { ApiError } from "@/lib/api/api-error";
import type { Viewer } from "@/lib/auth/viewer";
import type { ApplyOptions, ApplyOutcome } from "@/lib/billing/entitlement";
import { LIFETIME_INTERVAL, pickPrimarySubscription, type EntitlementSummary } from "@/lib/billing/entitlement-rules";
import { BILLING_PLANS, LIFETIME_PRODUCT, isProductKey, type ProductKey } from "@/lib/billing/plans";
import {
  BillingConfigError,
  BillingProviderError,
  type BillingProvider,
  type CheckoutSnapshot,
  type OrderSnapshot,
  type SubscriptionSnapshot,
} from "@/lib/billing/providers/types";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";

const DAY_MS = 86_400_000;

/** The users columns the activation read needs (one statement, by primary key). */
export type ActivationRow = {
  email: string;
  billingCustomerId: string | null;
  subscriptionProductId: string | null;
  /** "lifetime" once a lifetime purchase was granted (entitlement-rules LIFETIME_INTERVAL). Optional for hand-built rows. */
  planInterval?: string | null;
  pendingCheckoutSessionId: string | null;
  pendingCheckoutPlan: string | null;
  pendingCheckoutAt: Date | null;
  /** The pending checkout's provider page (m4r), handed back only while open and reusable. Optional for hand-built rows. */
  pendingCheckoutUrl?: string | null;
  trialOfferedAt: Date | null;
  lastPaymentFailedAt: Date | null;
  /** The checkout this user last started, never cleared on success (tester 293eb2ee). Optional for hand-built rows. */
  lastCheckoutSessionId?: string | null;
};

export const ACTIVATION_ROW_SQL = `SELECT email, "billingCustomerId", "subscriptionProductId", "planInterval", "pendingCheckoutSessionId",
       "pendingCheckoutPlan", "pendingCheckoutAt", "pendingCheckoutUrl", "trialOfferedAt", "lastPaymentFailedAt", "lastCheckoutSessionId"
FROM users WHERE id = $1`;

export type ActivationVia = "db" | "self_heal" | null;

export type ActivationResult = {
  data: ActivationData;
  /** How `active` was reached (null unless active): the row already said so, or this request's provider check. */
  via: ActivationVia;
  /** True when this request called the billing provider (span tag `provider_called: yes|no`, plan 9.1). */
  providerCalled: boolean;
};

export interface ActivationDeps {
  readRow(userId: bigint): Promise<ActivationRow | null>;
  /** The configured billing provider (`billingProvider()`): null when not configured; throws BillingConfigError on an unsafe config. */
  provider(): BillingProvider | null;
  /**
   * True when this request may ask the provider: PROVIDER_ACTIVATION_LIMIT (1 / 5 s per user) for a poll,
   * PROVIDER_FORCE_ACTIVATION_LIMITS (1 / 5 s and 6 / min per user) for `force=1`.
   */
  allowProviderCheck(clerkUserId: string, opts?: { force: boolean }): Promise<boolean>;
  /** entitlement.ts applySubscriptionSnapshot (the webhook's compare-and-set). */
  applySubscription(snapshot: SubscriptionSnapshot, options: ApplyOptions): Promise<ApplyOutcome>;
  /** entitlement.ts applyLifetimeOrder (the webhook's lifetime grant, same compare-and-set). */
  applyLifetime(order: OrderSnapshot, options: ApplyOptions): Promise<ApplyOutcome>;
  /** membership.ts entitlementOf for this viewer. */
  toWire(summary: EntitlementSummary, viewer: Viewer, now: Date): Entitlement;
  warn(message: string, context: Record<string, string>): void;
}

/** "k•••@gmail.com": the first character of the local part, then the domain. */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return null;
  const masked = `${email[0]}•••@${email.slice(at + 1)}`;
  return masked.length <= 120 ? masked : null;
}

/** "sub_8F2K…Q1": the first 8 and the last 2 characters of a provider id (≤ 16 characters, the contract's cap). */
export function shortReference(id: string | null | undefined): string | null {
  if (!id) return null;
  return id.length <= 11 ? id : `${id.slice(0, 8)}…${id.slice(-2)}`;
}

/** The checkout belongs to the viewer: its customer's external id is our reference, or its customer is the row's. */
export function ownsCheckout(checkout: Pick<CheckoutSnapshot, "customerRef" | "customerId">, viewer: Pick<Viewer, "ref">, row: Pick<ActivationRow, "billingCustomerId">): boolean {
  if (checkout.customerRef && checkout.customerRef === viewer.ref) return true;
  return !!checkout.customerId && !!row.billingCustomerId && checkout.customerId === row.billingCustomerId;
}

function productPlan(key: ProductKey): NonNullable<ActivationData["plan"]> {
  if (key === "lifetime") return { interval: null, priceCents: LIFETIME_PRODUCT.priceCents, lifetime: true };
  return { interval: BILLING_PLANS[key].interval, priceCents: BILLING_PLANS[key].priceCents, lifetime: false };
}

/** The plan the entitlement holds, or null (not entitled, or a product we cannot price). */
function heldPlan(entitlement: Entitlement): ActivationData["plan"] {
  if (!entitlement.entitled || entitlement.priceCents === null) return null;
  // `planKey` is read as a string: the wire enum gains "lifetime" with the viewer contract.
  if ((entitlement.planKey as string | null) === "lifetime") return { interval: null, priceCents: entitlement.priceCents, lifetime: true };
  return entitlement.interval ? { interval: entitlement.interval, priceCents: entitlement.priceCents, lifetime: false } : null;
}

/** Active: the plan held (else the one bought). Waiting: the plan being bought (else the one held). */
function planOf(state: ActivationData["state"], entitlement: Entitlement, row: ActivationRow | null): ActivationData["plan"] {
  const key = row?.pendingCheckoutPlan;
  const buying = isProductKey(key) ? productPlan(key) : null;
  const held = heldPlan(entitlement);
  return state === "active" ? (held ?? buying) : (buying ?? held);
}

/**
 * The answer for a state (pure; the route and the RSC page render the same object). `heldRef`: the subscription (or
 * lifetime order) id this request just applied, else the viewer's stored one is used when entitled.
 */
export function activationData(
  state: ActivationData["state"],
  reason: ActivationData["reason"],
  entitlement: Entitlement,
  viewer: Viewer,
  row: ActivationRow | null,
  params: ActivationQuery,
  now: Date,
  heldRef?: string | null,
  /** The provider's own page of an open checkout (it said open and not expired), preferred to the row's stored one. */
  providerPage?: string | null,
): ActivationData {
  if (state === "not_found") {
    // Tester F2: nothing about a checkout we cannot find — no plan, price, charge date, reference or wait.
    const e = entitlement;
    return {
      state,
      reason: null,
      entitlement: e,
      trial: { active: e.trial.active, endsAt: e.trial.endsAt, chargeDate: null },
      plan: null,
      emailMasked: maskEmail(row?.email ?? viewer.billing.email),
      reference: null,
      resumeUrl: null,
      waitedMs: 0,
    };
  }
  const pendingAt = row?.pendingCheckoutAt ?? null;
  const trialOffered = !!(row?.trialOfferedAt && pendingAt && row.trialOfferedAt.getTime() >= pendingAt.getTime() - 1_000);
  // A lifetime purchase is charged once, today: no charge date while it is on its way (even over a trialing subscription).
  const buyingLifetime = state !== "active" && row?.pendingCheckoutPlan === "lifetime";
  const chargeDate = buyingLifetime
    ? null
    : entitlement.trial.active
      ? entitlement.trial.endsAt
      : !entitlement.entitled && trialOffered && pendingAt
        ? new Date(pendingAt.getTime() + TRIAL_DAYS * DAY_MS).toISOString()
        : null;
  const held = state === "active" && entitlement.entitled ? (heldRef ?? viewer.billing.subscriptionId) : null;
  return {
    state,
    reason,
    entitlement,
    trial: { active: entitlement.trial.active, endsAt: entitlement.trial.endsAt, chargeDate },
    plan: planOf(state, entitlement, row),
    emailMasked: maskEmail(row?.email ?? viewer.billing.email),
    reference: shortReference(held ?? params.checkout_id ?? row?.pendingCheckoutSessionId ?? null),
    resumeUrl: state === "pending" && reason === "unpaid" ? (safePage(providerPage) ?? resumableUrl(row, now)) : null,
    waitedMs: pendingAt ? Math.max(0, Math.round(now.getTime() - pendingAt.getTime())) : 0,
  };
}

/** The row's own open provider page while it may still be reused (checkout.ts FIX-2 reuses it for 30 min), else null. */
function resumableUrl(row: ActivationRow | null, now: Date): string | null {
  const url = row?.pendingCheckoutUrl;
  const at = row?.pendingCheckoutAt;
  if (!url || !at || now.getTime() - at.getTime() > PENDING_CHECKOUT_TTL_MS) return null;
  return safePage(url);
}

/** Only an http(s) page of sane length is ever handed to the browser. */
function safePage(url: string | null | undefined): string | null {
  return url && /^https?:\/\//.test(url) && url.length <= 512 ? url : null;
}

function upstreamUnavailable(err: unknown): ApiError {
  const kind = err instanceof BillingProviderError && err.kind === "timeout" ? "timeout" : "error";
  return new ApiError("upstream_unavailable", { details: { provider: "billing", kind } });
}

function notConfigured(): ApiError {
  return new ApiError("not_configured", { message: "Billing is not configured.", details: { provider: "billing" } });
}

/** Outcomes whose `entitlement` is the member's state after the apply (a duplicate or superseded one is not written, but the row's own plan entitles). */
const SETTLED: ReadonlySet<ApplyOutcome["status"]> = new Set(["applied", "stale", "duplicate", "superseded"]);

/** getActivation with how it got there (the route's telemetry). */
export async function resolveActivation(
  viewer: Viewer,
  params: ActivationQuery,
  opts: { provider: boolean; now: Date },
  deps?: ActivationDeps,
): Promise<ActivationResult> {
  const now = opts.now;
  const entitled = viewer.entitlement.entitled;
  // An entitled viewer is active without a statement, unless the URL is a checkout return (its pending checkout may
  // be a lifetime purchase still on its way).
  if (entitled && !params.checkout_id) {
    return { data: activationData("active", null, viewer.entitlement, viewer, null, params, now), via: "db", providerCalled: false };
  }
  const d = deps ?? (await defaultActivationDeps());
  const row = await d.readRow(viewer.id);
  const upgrading = !!row && row.pendingCheckoutPlan === "lifetime" && row.planInterval !== LIFETIME_INTERVAL;
  if (entitled && !upgrading) {
    // Tester F1 (293eb2ee): a member's own checkout return (the row's pending or last checkout) is thanked; any other
    // checkout_id is not a purchase of theirs: "You're already a member" (reason already_member), from the database.
    const own = params.checkout_id === row?.pendingCheckoutSessionId || params.checkout_id === row?.lastCheckoutSessionId;
    const reason = own ? null : "already_member";
    if (!own && opts.provider) d.warn("billing.activation_unknown_checkout", { user: viewer.ref });
    return { data: activationData("active", reason, viewer.entitlement, viewer, row, params, now), via: "db", providerCalled: false };
  }

  // 2b (tester F2, M4): a URL checkout that is not this row's own pending one. Answered from the database alone.
  if (params.checkout_id && params.checkout_id !== row?.pendingCheckoutSessionId) {
    if (opts.provider) d.warn("billing.activation_unknown_checkout", { user: viewer.ref });
    return { data: activationData("not_found", null, viewer.entitlement, viewer, row, params, now), via: null, providerCalled: false };
  }

  const pendingAt = row?.pendingCheckoutAt ?? null;
  const answer = (
    state: ActivationData["state"],
    reason: ActivationData["reason"],
    entitlement: Entitlement,
    via: ActivationVia,
    providerCalled: boolean,
    heldRef?: string | null,
    providerPage?: string | null,
  ): ActivationResult => ({
    data: activationData(state, reason, entitlement, viewer, row, params, now, heldRef, providerPage),
    via,
    providerCalled,
  });

  // A decline recorded after this checkout started. It is the answer unless the caller can prove a later success on
  // the same provider page (a second card accepted): the provider's return carries the checkout_id, Check Again sends
  // force=1. Those still ask the provider, at once (a decline already happened, nothing to wait for), so a member who
  // paid on the second attempt is never stuck at "failed" when the success webhook is late or lost (FIX-1).
  const declined = !!(row?.lastPaymentFailedAt && pendingAt && row.lastPaymentFailedAt.getTime() > pendingAt.getTime());
  const force = params.force === "1";
  // `pending` names what the provider said (null: not asked); a recorded decline wins over an open checkout.
  const notActive = (providerCalled: boolean, pending: "unpaid" | "processing" | null = null, providerPage: string | null = null) =>
    declined ? answer("failed", "declined", viewer.entitlement, null, providerCalled) : answer("pending", pending, viewer.entitlement, null, providerCalled, null, providerPage);
  const notFound = (providerCalled: boolean) => answer("not_found", null, viewer.entitlement, null, providerCalled);
  if (declined && !(force || params.checkout_id)) return notActive(false);

  const checkoutId = params.checkout_id ?? row?.pendingCheckoutSessionId ?? null;
  const waitedEnough = declined || !pendingAt || now.getTime() - pendingAt.getTime() > ACTIVATION_PROVIDER_AFTER_MS;
  if (!opts.provider || !row || !waitedEnough || !checkoutId) return notActive(false);
  if (!(await d.allowProviderCheck(viewer.clerkUserId, { force }))) return notActive(false);

  let provider: BillingProvider | null;
  try {
    provider = d.provider();
  } catch (err) {
    if (!(err instanceof BillingConfigError)) throw err;
    d.warn("billing.provider_config_refused", { user: viewer.ref });
    provider = null;
  }
  if (!provider) {
    if (force) throw notConfigured();
    return notActive(false);
  }
  // M4: only the checkout this row recorded is ever looked up (step 2b answered any other id with no provider call).
  try {
    const checkout = await provider.retrieveCheckout(checkoutId);
    if (!ownsCheckout(checkout, viewer, row)) {
      d.warn("billing.activation_foreign_checkout", { user: viewer.ref });
      return notFound(true);
    }
    if (checkout.state === "failed") return answer("failed", "declined", viewer.entitlement, null, true);
    // Past its expiry while the provider's status has not flipped yet: expired all the same.
    const expired = checkout.state === "expired" || (checkout.state === "open" && !!checkout.expiresAt && checkout.expiresAt.getTime() <= now.getTime());
    if (expired) return answer("failed", "cancelled", viewer.entitlement, null, true);
    // Tester ff067f6b: Finish Checkout whenever the provider reports it open (and not expired), on the page it returns.
    if (checkout.state === "open") return notActive(true, "unpaid", checkout.url ?? null);
    if (checkout.state !== "paid") return notActive(true, "processing");

    const options: ApplyOptions = { source: "api", userId: viewer.id };
    const orders = await provider.ordersOfCheckout(checkout.sessionId);
    const lifetimeOrder = orders.find((o) => provider.productKeyOf(o.productId) === "lifetime");
    let outcome: ApplyOutcome;
    if (lifetimeOrder) {
      outcome = await d.applyLifetime(lifetimeOrder, options);
    } else {
      const subscriptionId = orders.find((o) => o.subscriptionId)?.subscriptionId ?? checkout.subscriptionId;
      const snapshot = subscriptionId
        ? await provider.retrieveSubscription(subscriptionId)
        : checkout.customerId
          ? pickPrimarySubscription(await provider.listSubscriptions(checkout.customerId), now)
          : null;
      if (!snapshot) return notActive(true, "processing");
      outcome = await d.applySubscription(snapshot, options);
    }
    if (SETTLED.has(outcome.status) && "entitlement" in outcome && outcome.entitlement.entitled) {
      // A subscriber's lifetime return is active only once the lifetime grant holds.
      if (!upgrading || outcome.entitlement.planKey === "lifetime") {
        return answer("active", null, d.toWire(outcome.entitlement, viewer, now), "self_heal", true, outcome.entitlement.subscriptionId);
      }
    }
    // Paid at the provider, not applied yet (a webhook still on its way): being confirmed.
    return notActive(true, "processing");
  } catch (err) {
    // The global provider budget is spent (lib/billing/provider-budget.ts): a poll keeps waiting, Check Again gets the 429.
    if (err instanceof ApiError && err.code === "rate_limited" && !force) return notActive(false);
    if (err instanceof ApiError) throw err;
    // The provider does not know the checkout (tester F2): the same neutral answer as an id that is not ours.
    if (err instanceof BillingProviderError && err.kind === "not_found") {
      d.warn("billing.activation_unknown_checkout", { user: viewer.ref });
      return notFound(true);
    }
    if (force) throw err instanceof BillingConfigError ? notConfigured() : upstreamUnavailable(err);
    d.warn("billing.activation_check_failed", { user: viewer.ref, error: err instanceof BillingProviderError ? err.kind : err instanceof Error ? err.name : "unknown" });
    return notActive(true);
  }
}

/** Plan 8.5.1 (signatures.md §3.2): the activation answer. Never sets cookies. */
export async function getActivation(
  viewer: Viewer,
  params: ActivationQuery,
  opts: { provider: boolean; now: Date },
  deps?: ActivationDeps,
): Promise<ActivationData> {
  return (await resolveActivation(viewer, params, opts, deps)).data;
}

async function defaultActivationDeps(): Promise<ActivationDeps> {
  const [{ prisma }, { logger }, { billingProvider }, { entitlementOf, isPaywallEnabled }, { budgetedBillingProvider }] = await Promise.all([
    import("@/lib/prisma"),
    import("@/lib/logger"),
    import("@/lib/billing/providers"),
    import("@/lib/auth/membership"),
    import("@/lib/billing/provider-budget"),
  ]);
  return {
    async readRow(userId) {
      const rows = await prisma.$queryRawUnsafe<ActivationRow[]>(ACTIVATION_ROW_SQL, userId);
      const r = rows[0];
      if (!r || typeof r.email !== "string") return null;
      return {
        email: r.email,
        billingCustomerId: r.billingCustomerId ?? null,
        subscriptionProductId: r.subscriptionProductId ?? null,
        planInterval: r.planInterval ?? null,
        pendingCheckoutSessionId: r.pendingCheckoutSessionId ?? null,
        pendingCheckoutPlan: r.pendingCheckoutPlan ?? null,
        pendingCheckoutAt: r.pendingCheckoutAt ?? null,
        pendingCheckoutUrl: r.pendingCheckoutUrl ?? null,
        trialOfferedAt: r.trialOfferedAt ?? null,
        lastPaymentFailedAt: r.lastPaymentFailedAt ?? null,
        lastCheckoutSessionId: r.lastCheckoutSessionId ?? null,
      };
    },
    provider: () => {
      const provider = billingProvider();
      return provider ? budgetedBillingProvider(provider) : null;
    },
    async allowProviderCheck(clerkUserId, opts) {
      const { checkRateLimit } = await import("@/lib/rate-limit-db");
      return (await checkRateLimit(opts?.force ? PROVIDER_FORCE_ACTIVATION_LIMITS : [PROVIDER_ACTIVATION_LIMIT], { clerkUserId, ip: null })).allowed;
    },
    applySubscription: async (snapshot, options) => (await import("@/lib/billing/entitlement")).applySubscriptionSnapshot(snapshot, options),
    applyLifetime: async (order, options) => (await import("@/lib/billing/entitlement")).applyLifetimeOrder(order, options),
    toWire: (summary, viewer, now) =>
      entitlementOf(summary, {
        role: viewer.role === "admin" ? "ADMIN" : "USER",
        billingCustomerId: viewer.billing.billingCustomerId,
        now,
        paywallEnabled: isPaywallEnabled(),
      }),
    warn(message, context) {
      try {
        logger.warn(message, context);
      } catch {
        // Logging never fails the poll.
      }
    },
  };
}
