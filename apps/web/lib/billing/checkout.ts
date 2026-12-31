// BIL-1's logic (phase-04 plan 7.5.1, 8.4, 8.5; D4-15, D4-19, D4-29; docs/decisions.md "Billing provider"); the route
// (app/api/checkout/route.ts) adds the Idempotency-Key replay around it. It speaks only the provider-neutral interface
// (lib/billing/providers/types.ts): the adapter owns the provider's API.
//
//   1. entitled → 409 already_subscribed, except a subscriber buying `lifetime` (the lifetime grant then cancels the
//      subscription now and refunds its unused part, entitlement.ts / webhook-apply.ts); a lifetime member → 409 for
//      anything (the users row says planInterval "lifetime");
//   2. one read of the user: the email and name come from the users row, never from the request or Clerk;
//   3. the live guard (listSubscriptions) runs only when the row has a provider customer AND a non-terminal status
//      (saves a round trip on first checkouts), and not for a lifetime checkout: an entitled subscription → 409
//      already_subscribed, on_hold / past_due → 402 payment_update_required (fix the card instead of buying twice);
//      a provider failure here does not block;
//   4. the trial (subscriptions only; lifetime never has one): eligible on the row (never trialled, never subscribed)
//      AND no trial-ledger hit on the email or a verified handle (8.4.3; a hit is reported as `trial_ledger_hit`);
//   5. createCheckout with our reference as the customer's external id (it ties every later object to this member),
//      metadata {userRef, plan, trial, source} (no Clerk id: minimisation), the success URL by source
//      (buildActivationReturnUrl: `/onboarding/activating` with onboarding-v3 on, else `/checkout/activating`; the
//      adapter appends its checkout id) and an allow-listed back link (buildCheckoutBackUrl);
//   6. one UPDATE records pendingCheckout* + lastCheckoutSource, trialOfferedAt when a trial was offered, and moves
//      onboardingStep monotonically to ACTIVATING for `source: onboarding` (D4-15);
//   7. CheckoutData (chargeDate = now + 7 d with a trial, else null; interval null for lifetime).
// Session reuse (BIL-1, plan §3 row 190; FIX-2): a checkout for the SAME product within PENDING_CHECKOUT_TTL_MS of the
// last one, whose provider session is still open (no payment yet, or one still in progress), answers that session
// again (its page, its trial offer and charge date) instead of opening a second one: two tabs never hold two trial
// sessions for one plan. A paid session is already_subscribed (FIX-1; a subscriber's paid subscription session does
// not block a lifetime checkout); a failed or expired one, another product, an older one or a provider that cannot
// say opens a new session. If two sessions are paid anyway (two plans in two tabs), the second subscription is never
// applied on any path and is cancelled before it charges (entitlement.ts, webhook-apply.ts; docs/decisions.md FX-13,
// FX-14).
// Provider failures are `502 upstream_unavailable {provider: "billing", kind}` (never the raw message); billing not
// configured, an unsafe provider config (BillingConfigError) or no product id is `503 not_configured`. Dependencies
// are injected (checkout.test.ts and the contract tests run without the provider or Postgres).
// D5: the hosted checkout locks its name field to what we send: a real name or none, never "Anonymous User".
import { realName } from "@/lib/onboarding/display-name";
import type { CheckoutBody, CheckoutData } from "@repo/contracts/http/billing";
import { ONBOARDING_STEPS_DB, PENDING_CHECKOUT_TTL_MS } from "@repo/contracts/http/p04-plain";
import { ApiError } from "@/lib/api/api-error";
import type { Viewer } from "@/lib/auth/viewer";
import { LIFETIME_INTERVAL } from "./entitlement-rules";
import { BILLING_PLANS, LIFETIME_PRODUCT, type ProductKey } from "./plans";
import { BillingConfigError, BillingProviderError, type BillingProvider } from "./providers/types";
import { buildActivationReturnUrl, buildCheckoutBackUrl } from "./return-url";
import type { LedgerHandle, LedgerHit } from "./trial-ledger";
import { TRIAL_DAYS, decideTrial } from "./trial-rules";

const DAY_MS = 86_400_000;

/** Statuses for which the provider may still hold a live subscription for this customer (step 3). */
export const LIVE_GUARD_STATUSES: ReadonlySet<string> = new Set(["active", "on_hold", "past_due", "paused", "pending"]);

/** Where a 402 payment_update_required sends the member: the portal alias (GET, 302 to the provider's portal). */
export const PAYMENT_UPDATE_PATH = "/api/customer-portal";

export type CheckoutUser = {
  email: string;
  name: string;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  subscriptionId: string | null;
  subscriptionStatus: string | null;
  billingCustomerId: string | null;
  /** "month" | "year" | "lifetime" (a lifetime purchase, entitlement-rules LIFETIME_INTERVAL) or null. */
  planInterval?: string | null;
  handles: LedgerHandle[];
  /** The last checkout this user started (FIX-1: a paid one blocks a second session). Optional for hand-built rows. */
  pendingCheckoutSessionId?: string | null;
  pendingCheckoutAt?: Date | null;
  /** FIX-2 session reuse: its product, its provider page, and whether it offered the trial (trialOfferedAt = its time). */
  pendingCheckoutPlan?: string | null;
  pendingCheckoutUrl?: string | null;
  trialOfferedAt?: Date | null;
};

/** Step 2: the user and the handles of their links (for the ledger probe), one statement. */
export const CHECKOUT_USER_SQL = `SELECT u.email, u.name, u."trialStartedAt", u."trialEndsAt", u."subscriptionId", u."subscriptionStatus",
       u."billingCustomerId", u."planInterval", u."pendingCheckoutSessionId", u."pendingCheckoutAt", u."pendingCheckoutPlan",
       u."pendingCheckoutUrl", u."trialOfferedAt",
       COALESCE((SELECT json_agg(json_build_object('provider', lower(la.provider::text), 'usernameLower', la."usernameLower",
                                                   'verified', la."verifiedAt" IS NOT NULL) ORDER BY la.id)
                   FROM linked_accounts la WHERE la."userId" = u.id), '[]'::json) AS handles
FROM users u WHERE u.id = $1`;

/**
 * Step 6, one statement. `$6` = a trial was offered; the step only moves forward (D4-15): ACTIVATING replaces an
 * earlier step, never DONE. `$7` is the DB step order (CT ONBOARDING_STEPS_DB).
 */
export const CHECKOUT_RECORD_SQL = `UPDATE users SET
  "pendingCheckoutSessionId" = $2,
  "lastCheckoutSessionId"    = $2,
  "pendingCheckoutPlan"      = $3,
  "pendingCheckoutAt"        = $4::timestamp(3),
  "pendingCheckoutUrl"       = $8,
  "lastCheckoutSource"       = $5,
  "trialOfferedAt"           = CASE WHEN $6::boolean THEN $4::timestamp(3) ELSE "trialOfferedAt" END,
  "onboardingStep"           = CASE WHEN $5::text = 'onboarding'
                                     AND array_position($7::text[], 'ACTIVATING') > array_position($7::text[], "onboardingStep"::text)
                                    THEN 'ACTIVATING'::"OnboardingStep" ELSE "onboardingStep" END,
  "updatedAt"                = $4::timestamp(3)
WHERE id = $1`;

export type CheckoutRecord = {
  userId: bigint;
  sessionId: string;
  plan: ProductKey;
  at: Date;
  source: CheckoutBody["source"];
  trial: boolean;
  checkoutUrl: string;
};

/**
 * A reused session (FIX-2): only the source and the monotonic onboarding step move; the session, its time and its
 * trial offer stay as recorded (the reuse window never extends itself). `$4` is the DB step order.
 */
export const CHECKOUT_REUSE_SQL = `UPDATE users SET
  "lastCheckoutSource" = $2,
  "onboardingStep"     = CASE WHEN $2::text = 'onboarding'
                               AND array_position($4::text[], 'ACTIVATING') > array_position($4::text[], "onboardingStep"::text)
                              THEN 'ACTIVATING'::"OnboardingStep" ELSE "onboardingStep" END,
  "updatedAt"          = $3::timestamp(3)
WHERE id = $1`;

export interface CheckoutDeps {
  readUser(userId: bigint): Promise<CheckoutUser | null>;
  /** The configured billing provider (`billingProvider()`): null when not configured; throws BillingConfigError on an unsafe config. */
  provider(): BillingProvider | null;
  checkLedger(input: { email: string; handles: LedgerHandle[] }): Promise<LedgerHit>;
  onboardingV3(viewer: Viewer): Promise<boolean>;
  record(input: CheckoutRecord): Promise<void>;
  /** CHECKOUT_REUSE_SQL. */
  recordReuse(input: { userId: bigint; source: CheckoutBody["source"]; at: Date }): Promise<void>;
  /** The app origin the provider returns to (BILLING_RETURN_ORIGIN's origin, else the canonical site). */
  origin(): string;
  /** Server event `trial_ledger_hit` (scheduled after the response). */
  ledgerHit(kind: "email" | "handle", viewer: Viewer): void;
  /**
   * fix-r28: server event `checkout_started_server` (scheduled after the response), once per answered checkout: a new
   * session or the reused open one. The client's `checkout_started` needs analytics consent; this one does not, so the
   * checkout step of the funnel is complete. Optional (unit-test fakes may leave it out). No amounts.
   */
  started?(props: CheckoutStartedProps, viewer: Viewer): void;
  warn(message: string): void;
}

export type CheckoutStartedProps = {
  source: CheckoutBody["source"];
  plan: ProductKey;
  plan_interval?: "month" | "year";
  is_trial: boolean;
};

/** `checkout_started_server` properties: lifetime has no interval. */
export function checkoutStartedProps(plan: ProductKey, source: CheckoutBody["source"], trial: boolean): CheckoutStartedProps {
  return { source, plan, ...(plan === "lifetime" ? {} : { plan_interval: plan === "yearly" ? ("year" as const) : ("month" as const) }), is_trial: trial };
}

function notConfigured(): ApiError {
  return new ApiError("not_configured", { message: "This plan is not available right now.", details: { provider: "billing" } });
}

/** A provider failure as the route answers it: the kind only (timeout or error), never the provider's message. */
function upstreamUnavailable(err: unknown): ApiError {
  const kind = err instanceof BillingProviderError && err.kind === "timeout" ? "timeout" : "error";
  return new ApiError("upstream_unavailable", { details: { provider: "billing", kind } });
}

async function liveGuard(provider: BillingProvider, customerId: string, warn: (m: string) => void): Promise<void> {
  let subscriptions;
  try {
    subscriptions = await provider.listSubscriptions(customerId);
  } catch (err) {
    // The global provider-call budget is spent (M4): the 429, never a checkout without its guard.
    if (err instanceof ApiError) throw err;
    warn("billing.checkout_guard_unreachable");
    return;
  }
  if (subscriptions.some((s) => s.status === "active")) throw new ApiError("already_subscribed");
  if (subscriptions.some((s) => s.status === "on_hold" || s.status === "past_due")) {
    throw new ApiError("payment_update_required", { details: { portalUrl: PAYMENT_UPDATE_PATH } });
  }
}

/**
 * FIX-1: two checkouts at once (two tabs or devices; a ledger hit or a returning lapsed buyer, so no trial and no live
 * subscription on the row yet). When the checkout this user started in the last PENDING_CHECKOUT_TTL_MS is already
 * paid at the provider (its webhook not yet applied), a second session would charge again: 409 already_subscribed,
 * and the activation page picks the first one up. An open, failed or expired session does not block a retry. Provider
 * unreachable → allowed (the webhook's duplicate guard still cancels a second paid subscription, webhook-apply.ts).
 *
 * The checkout this user started in the last PENDING_CHECKOUT_TTL_MS, asked at the provider once: "paid" (FIX-1),
 * "open" (FIX-2: reusable for the same product; open or processing), else "none" (none recent, failed, expired, or
 * the provider unreachable: a new session).
 */
async function pendingSessionState(provider: BillingProvider, user: CheckoutUser, now: Date, warn: (m: string) => void): Promise<"paid" | "open" | "none"> {
  const id = user.pendingCheckoutSessionId;
  const at = user.pendingCheckoutAt;
  if (!id || !at || now.getTime() - at.getTime() > PENDING_CHECKOUT_TTL_MS) return "none";
  let state: string;
  try {
    state = (await provider.retrieveCheckout(id)).state;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    warn("billing.checkout_paid_guard_unreachable");
    return "none";
  }
  if (state === "paid") return "paid";
  return state === "open" || state === "processing" ? "open" : "none";
}

/** The open session to answer again for `plan`, or null (FIX-2 session reuse). */
function reusableSession(user: CheckoutUser, plan: ProductKey): { sessionId: string; checkoutUrl: string; at: Date; trial: boolean } | null {
  const { pendingCheckoutSessionId: id, pendingCheckoutUrl: url, pendingCheckoutAt: at, pendingCheckoutPlan } = user;
  if (!id || !url || !at || pendingCheckoutPlan !== plan) return null;
  // The trial this session offered: recorded in the same UPDATE as its time (CHECKOUT_RECORD_SQL), and only while the
  // row still has never trialled. A lifetime session never offers one.
  const trial = plan !== "lifetime" && !!user.trialOfferedAt && user.trialOfferedAt.getTime() === at.getTime() && !user.trialStartedAt;
  return { sessionId: id, checkoutUrl: url, at, trial };
}

export async function startCheckout(viewer: Viewer, body: CheckoutBody, now: Date, deps: CheckoutDeps): Promise<CheckoutData> {
  const lifetime = body.plan === "lifetime";
  // A subscriber may buy lifetime (only lifetime); everything else is already theirs.
  if (viewer.entitlement.entitled && !lifetime) throw new ApiError("already_subscribed");

  const user = await deps.readUser(viewer.id);
  if (!user) throw new ApiError("unauthorized");
  if (viewer.entitlement.entitled && user.planInterval === LIFETIME_INTERVAL) throw new ApiError("already_subscribed");

  let provider: BillingProvider | null;
  try {
    provider = deps.provider();
  } catch (err) {
    if (err instanceof BillingConfigError) {
      deps.warn("billing.provider_config_refused");
      throw notConfigured();
    }
    throw err;
  }
  const productId = provider?.productId(body.plan) ?? null;
  if (!provider || !productId) throw notConfigured();

  if (!lifetime && user.billingCustomerId && user.subscriptionStatus && LIVE_GUARD_STATUSES.has(user.subscriptionStatus)) {
    await liveGuard(provider, user.billingCustomerId, deps.warn);
  }
  const pending = await pendingSessionState(provider, user, now, deps.warn);
  // A paid lifetime session blocks everything; a paid subscription session blocks everything but a lifetime checkout.
  if (pending === "paid" && (!lifetime || user.pendingCheckoutPlan === "lifetime")) throw new ApiError("already_subscribed");
  const reuse = pending === "open" ? reusableSession(user, body.plan) : null;
  if (reuse) {
    await deps.recordReuse({ userId: viewer.id, source: body.source, at: now });
    deps.started?.(checkoutStartedProps(body.plan, body.source, reuse.trial), viewer);
    return checkoutData(body.plan, reuse.sessionId, reuse.checkoutUrl, reuse.trial, reuse.at);
  }

  let trial = false;
  if (!lifetime) {
    const decision = await decideTrial(user, () => deps.checkLedger({ email: user.email, handles: user.handles }));
    if (!decision.trial && decision.reason === "ledger") deps.ledgerHit(decision.kind, viewer);
    trial = decision.trial;
  }

  const onboardingV3 = body.source === "onboarding" ? await deps.onboardingV3(viewer) : false;
  const origin = deps.origin();
  const successUrl = buildActivationReturnUrl(body.source, body.returnPath, origin, { onboardingV3, plan: body.plan });
  const returnUrl = buildCheckoutBackUrl(body.source, origin, { onboardingV3, plan: body.plan });

  let session: { sessionId: string; checkoutUrl: string };
  try {
    session = await provider.createCheckout({
      productKey: body.plan,
      productId,
      customerRef: viewer.ref,
      customerId: user.billingCustomerId,
      email: user.email,
      name: realName(user.name),
      metadata: { userRef: viewer.ref, plan: body.plan, trial: trial ? "yes" : "no", source: body.source },
      trial,
      successUrl,
      returnUrl,
      theme: body.theme ?? "system",
    });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    deps.warn(`billing.checkout_create_failed:${err instanceof BillingProviderError ? err.kind : err instanceof Error ? err.name : "unknown"}`);
    if (err instanceof BillingConfigError) throw notConfigured();
    throw upstreamUnavailable(err);
  }

  await deps.record({
    userId: viewer.id,
    sessionId: session.sessionId,
    plan: body.plan,
    at: now,
    source: body.source,
    trial,
    checkoutUrl: session.checkoutUrl,
  });
  deps.started?.(checkoutStartedProps(body.plan, body.source, trial), viewer);
  return checkoutData(body.plan, session.sessionId, session.checkoutUrl, trial, now);
}

/** CheckoutData for a session started at `startedAt` (the charge date counts from the session's own start). */
function checkoutData(plan: ProductKey, sessionId: string, checkoutUrl: string, trial: boolean, startedAt: Date): CheckoutData {
  const priced = plan === "lifetime" ? { priceCents: LIFETIME_PRODUCT.priceCents, interval: null } : BILLING_PLANS[plan];
  return {
    checkoutUrl,
    sessionId,
    plan,
    trial,
    chargeDate: trial ? new Date(startedAt.getTime() + TRIAL_DAYS * DAY_MS).toISOString() : null,
    priceCents: priced.priceCents,
    currency: "USD",
    interval: priced.interval,
  };
}

/** Production dependencies (Prisma, the provider registry, flags, PostHog), loaded lazily so route modules import under plain Node. */
export async function defaultCheckoutDeps(opts: {
  env: Readonly<Record<string, string | undefined>>;
  after: (task: () => unknown) => void;
  log: (level: "warn" | "error", message: string) => void;
}): Promise<CheckoutDeps> {
  const [{ prisma }, { billingProvider }, { resolveAppOrigin }, { BASE_URL }, { budgetedBillingProvider }] = await Promise.all([
    import("@/lib/prisma"),
    import("./providers"),
    import("./return-url"),
    import("@/lib/seo"),
    import("./provider-budget"),
  ]);
  return {
    async readUser(userId) {
      const rows = await prisma.$queryRawUnsafe<CheckoutUser[]>(CHECKOUT_USER_SQL, userId);
      return rows[0] ?? null;
    },
    // Security review M4: checkout create spends from the global provider-call budget (spent → 429).
    provider: () => {
      const provider = billingProvider(opts.env);
      return provider ? budgetedBillingProvider(provider) : null;
    },
    async checkLedger(input) {
      const { checkTrialLedger } = await import("./trial-ledger");
      return checkTrialLedger(prisma, input);
    },
    async onboardingV3(viewer) {
      const { getFlags } = await import("@/lib/flags");
      return (await getFlags(viewer))["onboarding-v3"] === true;
    },
    async record(r) {
      await prisma.$executeRawUnsafe(
        CHECKOUT_RECORD_SQL,
        r.userId,
        r.sessionId,
        r.plan,
        r.at.toISOString(),
        r.source,
        r.trial,
        [...ONBOARDING_STEPS_DB],
        r.checkoutUrl.slice(0, 512),
      );
    },
    async recordReuse(r) {
      await prisma.$executeRawUnsafe(CHECKOUT_REUSE_SQL, r.userId, r.source, r.at.toISOString(), [...ONBOARDING_STEPS_DB]);
    },
    origin: () => resolveAppOrigin({ BILLING_RETURN_ORIGIN: opts.env.BILLING_RETURN_ORIGIN }, BASE_URL),
    ledgerHit(kind, viewer) {
      opts.after(async () => {
        const { captureBillingServerEvent } = await import("./server-events");
        await captureBillingServerEvent("trial_ledger_hit", { kind }, viewer.ref);
      });
    },
    started(props, viewer) {
      opts.after(async () => {
        const { captureBillingServerEvent } = await import("./server-events");
        await captureBillingServerEvent("checkout_started_server", props, viewer.ref);
      });
    },
    warn: (message) => opts.log("warn", message),
  };
}
