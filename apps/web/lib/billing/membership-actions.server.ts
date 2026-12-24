// The membership actions under `account-v3` (phase-10 plan §7.1 BIL-7…15, INT-P2/P3, §7.3, §8.3-8.5; D6). Every
// provider call goes through the provider-neutral billing interface (`billingProvider()`, lib/billing/providers: the
// configured adapter, the in-memory adapter in unit tests, the e2e fake in test builds), timed as
// `billing.provider.latency_ms`; every subscription write lands through P1's compare-and-set
// (`applySubscriptionSnapshot`, ordered by the provider object's own time); every response carries the re-derived
// `MembershipView` read back from the users row.
//
// Ownership: a subscription is the viewer's when its provider customer is the one on the users row
// (`snapshot.customerId === billingCustomerId`). A row without a customer yet links it only when the provider says the
// customer is ours (`snapshot.customerRef === viewer.ref`, the external id our checkout set); never by email.
//
// Errors are route() errors: 404 `not_found {reason}`, 409 `conflict {reason}` (the §5.6 reasons, `lifetime_member` for
// a lifetime purchase, `payment_declined` when the provider refuses a plan change's charge), 402
// `payment_update_required` (past due), 502 `upstream_unavailable {kind, provider:"billing"}` (provider down; a failed
// refresh after a write that landed carries the stored view in `details.membership`), 503 `not_configured`. A
// provider's own message never reaches the member.
import "server-only";
import type { MembershipView } from "@repo/contracts/http/billing";
import { MEMBERSHIP_PATH, STORE_IN_SENTENCE, type CancelFeedback, type CancelOffer, type PauseMode } from "@repo/contracts/http/billing.plain";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { entitlementOf, isPaywallEnabled } from "@/lib/auth/membership";
import type { Viewer, ViewerBillingRow } from "@/lib/auth/viewer";
import { kickAt, pauseEdgeJobSql, utcDay } from "@/lib/notify/jobs.server";
import { recordBillingProviderLatency } from "@/lib/p10/metrics.server";
import { BASE_URL } from "@/lib/seo";
import { applyLifetimeOrder, applySubscriptionSnapshot, summarizeUserEntitlement } from "./entitlement";
import { LIFETIME_INTERVAL, pickPrimarySubscription } from "./entitlement-rules";
import { captureMembershipEvent } from "./membership-events.server";
import { CANCEL_AUDIT_ACTION, MEMBERSHIP_ROW_SELECT, membershipViewOf, pauseModeOf } from "./membership.server";
import { decidePause, decideUnpause, pauseEdgeJobs, PAUSE_END_EDGE_DELAY_MS } from "./pause-rules";
import { BILLING_PLANS, resolvePlanFromProductId, type PlanKey } from "./plans";
import { BillingNotConfiguredError, getProductCatalog, getProductIdForPlan } from "./products";
import { billingProvider } from "./providers";
import { BillingConfigError, BillingProviderError, type BillingProvider, type SubscriptionSnapshot } from "./providers/types";
import { resolveAppOrigin, safeActivationPath } from "./return-url";
import { storeOf, type StoreId } from "./stores/ids";
import { decidePlanChange, isPlanChangeRejection, type CurrentPlanKey, type PlanChangePreview } from "./subscription-action-rules";
import { budgetedBillingProvider } from "./provider-budget";
import { timedBillingProvider } from "./timed-api";
import { isSubscriptionInTrial } from "./trial-rules";
import { estimateProration } from "./proration-estimate";
import { pauseEdgeDedupeKey } from "@repo/contracts/internal/jobs";
import { audit } from "@/lib/audit";

/** BIL-8: kept for the contract (the switch modal's own timeout); the provider has no preview call to bound. */
export const PREVIEW_TIMEOUT_MS = 4_000;
/** BIL-15 / reconcile / INT-P2: one subscription read. */
export const RETRIEVE_TIMEOUT_MS = 8_000;
/** BIL-13: where the provider's portal sends the member back after the card update. */
export const PAYMENT_RETURN_PATH = "/settings/membership?payment=updated";

type Db = {
  $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T>;
  $executeRaw(query: Prisma.Sql): Promise<number>;
  $transaction<T>(fn: (tx: { $executeRaw(query: Prisma.Sql): Promise<number> }) => Promise<T>): Promise<T>;
};

export type ActionDeps = {
  api: BillingProvider;
  db: Db;
  now: Date;
  after: (task: () => unknown) => void;
  env: Readonly<Record<string, string | undefined>>;
};

function notConfigured(cause?: unknown): ApiError {
  return new ApiError("not_configured", { message: "Billing is not available right now.", details: { provider: "billing" }, ...(cause ? { cause } : {}) });
}

/**
 * The configured billing provider with every call timed (`billing.provider.latency_ms`), or null when billing is not
 * configured here. Throws BillingConfigError on an unsafe configuration (fail closed). For callers outside a route
 * (the reconcile task, account deletion, the pause edge).
 */
export function meteredBillingProvider(): BillingProvider | null {
  const provider = billingProvider();
  return provider ? timedBillingProvider(provider, recordBillingProviderLatency) : null;
}

/**
 * The provider, or 503 `not_configured` (no provider here, or an unsafe configuration). By default every call spends
 * from the global provider-call budget (security review M4, lib/billing/provider-budget.ts: spent → 429): the member's
 * own routes. Internal callers (the worker's pause edge and customer sync, the Clerk webhook) pass `budget: false`.
 */
export async function requireBillingApi(opts: { budget?: boolean } = {}): Promise<BillingProvider> {
  let provider: BillingProvider | null;
  try {
    provider = meteredBillingProvider();
  } catch (err) {
    if (err instanceof BillingConfigError) throw notConfigured(err);
    throw err;
  }
  if (!provider) throw notConfigured();
  return opts.budget === false ? provider : budgetedBillingProvider(provider);
}

/** Production deps for a route (prisma, route()'s after, the request clock); `budget` as requireBillingApi. */
export async function actionDeps(now: Date, opts: { budget?: boolean } = {}): Promise<ActionDeps> {
  const [{ prisma }, api] = await Promise.all([import("@/lib/prisma"), requireBillingApi(opts)]);
  const routeDeps = getRouteDeps();
  return { api, db: prisma as unknown as Db, now, after: routeDeps.after, env: routeDeps.env };
}

// ── Errors ───────────────────────────────────────────────────────────────────────────────────────────────────────
function isTimeout(err: unknown): boolean {
  if (err instanceof BillingProviderError) return err.kind === "timeout";
  const name = err instanceof Error ? err.name : "";
  return /timeout/i.test(name) || (err as { code?: unknown } | null)?.code === "ETIMEDOUT";
}

/**
 * A provider failure as a route error (never with the provider's message):
 *   - not configured (no product id, an unsafe config) → 503 `not_configured`;
 *   - `not_found` → 404 `not_found`;
 *   - `rejected` (the provider's 4xx answer) where the caller names a decline reason (a plan change whose charge the
 *     provider refused: a declined card, a payment that needs the member's action) → 409 `conflict {reason}`;
 *   - anything else (timeout, rate limit, outage, our credentials refused, a bad answer) → 502 `upstream_unavailable
 *     {kind, provider:"billing"}` (`kind` "timeout" for a timeout, else the caller's).
 */
export function providerError(err: unknown, kind: "error" | "timeout" | "refresh", declinedReason?: "payment_declined"): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof BillingNotConfiguredError) return new ApiError("not_configured", { message: "This plan is not available right now.", cause: err });
  if (err instanceof BillingConfigError) return notConfigured(err);
  if (err instanceof BillingProviderError) {
    if (err.kind === "not_found") return new ApiError("not_found", { message: "Not found at our payment provider.", cause: err });
    if (declinedReason && err.kind === "rejected") {
      return new ApiError("conflict", { message: "The payment was declined. Nothing changed.", details: { reason: declinedReason }, cause: err });
    }
  }
  return new ApiError("upstream_unavailable", {
    message: "Our payment provider did not answer. Nothing changed.",
    details: { kind: isTimeout(err) ? "timeout" : kind, provider: "billing" },
    cause: err,
  });
}

// ── Reads ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The users row's billing columns (one statement). */
export async function readBillingRow(db: Db, userId: bigint): Promise<ViewerBillingRow & { id: bigint; referenceId: string; email: string; googleId: string }> {
  const cols = Object.keys(MEMBERSHIP_ROW_SELECT)
    .map((c) => (c === "role" ? `u.role::text AS role` : `u."${c}"`))
    .join(", ");
  const rows = await db.$queryRaw<(ViewerBillingRow & { id: bigint; referenceId: string; email: string; googleId: string })[]>(
    Prisma.sql`SELECT u.id, u."referenceId", u.email, u."googleId", ${Prisma.raw(cols)} FROM users u WHERE u.id = ${userId}`,
  );
  const row = rows[0];
  if (!row) throw new ApiError("not_found", { message: "No account." });
  return row;
}

/** The view of the row as it is now in the database. */
export async function membershipFromDb(deps: Pick<ActionDeps, "db" | "now" | "env">, userId: bigint): Promise<MembershipView> {
  return membershipViewOf(await readBillingRow(deps.db, userId), deps.now, deps.env);
}

/** True when the viewer's row holds a lifetime purchase (granted or refunded): no subscription action applies. */
export function isLifetimeViewer(viewer: Viewer): boolean {
  return viewer.billing.row?.planInterval === LIFETIME_INTERVAL || viewer.billing.summary.planKey === "lifetime";
}

/** 409 `lifetime_member`: a lifetime purchase has nothing to switch, cancel, resume or pause. */
export function lifetimeRefusal(): ApiError {
  return new ApiError("conflict", { message: "A lifetime membership has no renewals to change.", details: { reason: "lifetime_member" } });
}

/**
 * Links the provider customer to the member's row while it has none (and no other row holds it). Used only when the
 * provider says the customer is ours (its external id is the member's referenceId).
 */
export async function linkBillingCustomer(db: Pick<Db, "$executeRaw">, userId: bigint, customerId: string, provider: string): Promise<boolean> {
  const linked = await db.$executeRaw(
    Prisma.sql`UPDATE users SET "billingCustomerId" = ${customerId}, "billingProvider" = COALESCE("billingProvider", ${provider})
      WHERE id = ${userId} AND "billingCustomerId" IS NULL
        AND NOT EXISTS (SELECT 1 FROM users o WHERE o."billingCustomerId" = ${customerId})`,
  );
  return linked === 1;
}

/** 409 `managed_by_store`: the App Store or Google Play bills this membership; only the buyer can change it, there. */
export function managedByStoreRefusal(store: StoreId): ApiError {
  return new ApiError("conflict", {
    message: `Your membership is billed by ${STORE_IN_SENTENCE[store]}. Manage it there.`,
    details: { reason: "managed_by_store", managedBy: store },
  });
}

/** Refuses the memberships our payment provider has no subscription for: a store's, and a lifetime purchase. */
function requireWebSubscription(viewer: Viewer): void {
  const store = storeOf(viewer.billing.subscriptionId);
  if (store) throw managedByStoreRefusal(store);
  if (isLifetimeViewer(viewer)) throw lifetimeRefusal();
}

export type Owned = { subscription: SubscriptionSnapshot; planKey: CurrentPlanKey; customerId: string };

/**
 * The viewer's subscription, fresh from the provider, proven to be theirs: its customer must be the one on the users
 * row. A row without a customer yet links the subscription's customer when the provider names our reference for it.
 */
export async function loadOwned(viewer: Viewer, deps: ActionDeps): Promise<Owned> {
  requireWebSubscription(viewer);
  const subscriptionId = viewer.billing.subscriptionId;
  const noSubscription = () => new ApiError("not_found", { message: "You do not have a membership yet.", details: { reason: "no_subscription" } });
  if (!subscriptionId) throw noSubscription();
  let subscription: SubscriptionSnapshot;
  try {
    subscription = await deps.api.retrieveSubscription(subscriptionId);
  } catch (err) {
    if (err instanceof BillingProviderError && err.kind === "not_found") throw noSubscription();
    throw providerError(err, "error");
  }
  let customerId = viewer.billing.billingCustomerId;
  if (!customerId && subscription.customerId && subscription.customerRef === viewer.ref) {
    if (await linkBillingCustomer(deps.db, viewer.id, subscription.customerId, deps.api.info.id)) customerId = subscription.customerId;
  }
  if (!customerId || subscription.customerId !== customerId) {
    throw new ApiError("not_found", { message: "This membership is not linked to your account.", details: { reason: "no_subscription" } });
  }
  return {
    subscription,
    customerId,
    planKey: resolvePlanFromProductId(subscription.productId, getProductCatalog())?.planKey ?? null,
  };
}

/** Sync the Clerk claims after the response when a write changed the row. */
function syncClaimsAfter(deps: Pick<ActionDeps, "after">, userId: bigint): void {
  const sync = getRouteDeps().syncClaims;
  deps.after(() => sync(userId));
}

/**
 * After a provider write: read the subscription again and apply it with the compare-and-set (the webhook that follows
 * is then a no-op), sync the Clerk claims when the row changed, and answer the re-derived view. When the read fails
 * the write still happened: 502 `upstream_unavailable {kind:"refresh"}` with the stored view.
 */
export async function refreshAfterWrite(viewer: Viewer, subscriptionId: string, deps: ActionDeps): Promise<MembershipView> {
  try {
    const fresh = await deps.api.retrieveSubscription(subscriptionId);
    const outcome = await applySubscriptionSnapshot(fresh, { source: "api", userId: viewer.id, now: deps.now });
    if (outcome.changed) syncClaimsAfter(deps, viewer.id);
  } catch (err) {
    const membership = await membershipFromDb(deps, viewer.id);
    throw new ApiError("upstream_unavailable", {
      message: "Your change was saved but we couldn't refresh it yet.",
      details: { kind: "refresh", provider: "billing", membership },
      cause: err,
    });
  }
  return membershipFromDb(deps, viewer.id);
}

/** `entitlement:changed` for a change the compare-and-set did not make (the local pause window), with its cause. */
export async function emitLocalChange(
  db: Db,
  userId: bigint,
  userRef: string,
  now: Date,
  cause: "pause_start" | "pause_end" | "snapshot",
): Promise<void> {
  const row = await readBillingRow(db, userId);
  const summary = summarizeUserEntitlement(row, now);
  const { emitEntitlementChanged } = await import("./emit");
  await emitEntitlementChanged(userRef, {
    v: 1,
    entitlement: entitlementOf(summary, { role: row.role, billingCustomerId: row.billingCustomerId, now, paywallEnabled: isPaywallEnabled() }),
    subscriptionUpdatedAt: row.subscriptionUpdatedAt ? row.subscriptionUpdatedAt.toISOString() : null,
    cause,
  });
}

function isPastDue(status: string | null | undefined): boolean {
  return status === "on_hold" || status === "past_due";
}

// ── BIL-15 refresh (the P10 half) ────────────────────────────────────────────────────────────────────────────────
export type RefreshOutcome = { membership: MembershipView; refreshed: boolean; changed: boolean };

/** What one refresh read found at the provider. */
type ProviderRead =
  | { kind: "subscription"; snapshot: SubscriptionSnapshot }
  | { kind: "order"; order: Awaited<ReturnType<BillingProvider["retrieveOrder"]>> }
  | { kind: "none" };

/**
 * The provider's state of the viewer's membership: a lifetime row's order; else the row's own subscription; else the
 * customer's primary subscription; else, without a customer on the row, the customer whose external id is the
 * viewer's reference (linked to the row, never looked up by email) and its primary subscription.
 */
async function readMembershipAtProvider(viewer: Viewer, deps: ActionDeps): Promise<ProviderRead> {
  // A store's id is not the provider's: such a member may still hold a web customer (their earlier membership).
  const subscriptionId = storeOf(viewer.billing.subscriptionId) ? null : viewer.billing.subscriptionId;
  if (subscriptionId && viewer.billing.row?.planInterval === LIFETIME_INTERVAL) {
    return { kind: "order", order: await deps.api.retrieveOrder(subscriptionId, { timeoutMs: RETRIEVE_TIMEOUT_MS }) };
  }
  if (subscriptionId) {
    return { kind: "subscription", snapshot: await deps.api.retrieveSubscription(subscriptionId, { timeoutMs: RETRIEVE_TIMEOUT_MS }) };
  }
  let customerId = viewer.billing.billingCustomerId;
  if (!customerId) {
    const found = await deps.api.findCustomerByRef(viewer.ref, { timeoutMs: RETRIEVE_TIMEOUT_MS });
    if (!found || !(await linkBillingCustomer(deps.db, viewer.id, found, deps.api.info.id))) return { kind: "none" };
    customerId = found;
  }
  const primary = pickPrimarySubscription(await deps.api.listSubscriptions(customerId, { timeoutMs: RETRIEVE_TIMEOUT_MS }), deps.now);
  return primary ? { kind: "subscription", snapshot: primary } : { kind: "none" };
}

/**
 * BIL-15: read the member's membership at the provider (readMembershipAtProvider), apply it with the provider object's
 * own time, derive again. A provider failure answers 502 `{kind:"refresh"}` with the stored view.
 */
export async function refreshFromProvider(viewer: Viewer, deps: ActionDeps): Promise<RefreshOutcome> {
  let read: ProviderRead;
  try {
    read = await readMembershipAtProvider(viewer, deps);
  } catch (err) {
    const membership = await membershipFromDb(deps, viewer.id);
    throw new ApiError("upstream_unavailable", {
      message: "Couldn't reach our payment provider. Your plan is not affected.",
      details: { kind: "refresh", provider: "billing", membership },
      cause: err,
    });
  }
  let changed = false;
  if (read.kind === "subscription") {
    changed = (await applySubscriptionSnapshot(read.snapshot, { source: "api", userId: viewer.id, now: deps.now })).changed;
  } else if (read.kind === "order") {
    changed = (await applyLifetimeOrder(read.order, { source: "api", userId: viewer.id, now: deps.now })).changed;
  }
  if (changed) syncClaimsAfter(deps, viewer.id);
  return { membership: await membershipFromDb(deps, viewer.id), refreshed: true, changed };
}

// ── BIL-7 / BIL-8 / BIL-9 plan switch ────────────────────────────────────────────────────────────────────────────
export type ChangePlanResult = { membership: MembershipView; message: string; change: "upgrade" | "downgrade"; paymentLink: string | null };

function decide(owned: Owned, plan: PlanKey, now: Date) {
  if (isPastDue(owned.subscription.status)) {
    throw new ApiError("payment_update_required", { message: "Update your payment method before changing plans." });
  }
  const decision = decidePlanChange(owned.planKey, owned.subscription.status, plan, { inTrial: isSubscriptionInTrial(owned.subscription, now) });
  if (isPlanChangeRejection(decision)) {
    throw new ApiError("conflict", { message: decision.message, details: { reason: decision.code } });
  }
  if (owned.subscription.cancelAtPeriodEnd) {
    throw new ApiError("conflict", { message: "Resume your membership before changing plans.", details: { reason: "not_active" } });
  }
  // fix-r10 item 3: an active plan whose period end has passed (the renewal is not confirmed yet). A prorated upgrade
  // would credit nothing and charge the full new price beside the pending renewal; a switch at renewal would be dated
  // in the past. Refused until the renewal lands and the period moves on (outside a trial, which ends on its own date).
  const periodEnd = owned.subscription.currentPeriodEnd?.getTime() ?? NaN;
  if (!isSubscriptionInTrial(owned.subscription, now) && Number.isFinite(periodEnd) && periodEnd < now.getTime()) {
    throw new ApiError("conflict", {
      message: "Plan changes open again once your renewal is confirmed.",
      details: { reason: "renewal_unconfirmed" },
    });
  }
  return decision;
}

export async function changePlan(viewer: Viewer, plan: PlanKey, deps: ActionDeps): Promise<ChangePlanResult> {
  const owned = await loadOwned(viewer, deps);
  const decision = decide(owned, plan, deps.now);
  const inTrial = isSubscriptionInTrial(owned.subscription, deps.now);
  try {
    // An upgrade outside a trial charges the prorated difference now (a refused charge leaves the plan as it was);
    // a downgrade or a trial switch takes effect at the period end.
    await deps.api.changePlan(owned.subscription.subscriptionId, { productId: getProductIdForPlan(decision.target), timing: decision.timing });
  } catch (err) {
    throw providerError(err, "error", "payment_declined");
  }
  const membership = await refreshAfterWrite(viewer, owned.subscription.subscriptionId, deps);
  const target = BILLING_PLANS[decision.target].label.toLowerCase();
  const message =
    decision.kind === "downgrade" ? `You will switch to the ${target} plan on your next renewal date.` : `You are now on the ${target} plan.`;
  // Only monthly ↔ yearly reach here (lifetime is refused earlier; a product outside the catalogue reads as monthly).
  const from = owned.planKey === "yearly" ? "yearly" : "monthly";
  deps.after(() => captureMembershipEvent("plan_switch_confirmed", { from, to: decision.target, kind: decision.kind, trial: inTrial, amountCents: null }, viewer.ref));
  // The provider charges the saved card itself: no confirmation link.
  return { membership, message, change: decision.kind, paymentLink: null };
}

export type PreviewResult = {
  preview: PlanChangePreview | null;
  change: "upgrade" | "downgrade";
  estimate: { amountCents: number; currency: "USD"; effectiveAt: string } | null;
};

/** The local estimate of an upgrade charged now (proration-estimate.ts), or null when nothing is charged today. */
export function upgradeEstimate(owned: Pick<Owned, "subscription">, decision: { target: PlanKey; timing: "now" | "period_end" }, now: Date): PreviewResult["estimate"] {
  const periodEnd = owned.subscription.currentPeriodEnd;
  const resolved = resolvePlanFromProductId(owned.subscription.productId, getProductCatalog());
  const interval = resolved?.interval ?? owned.subscription.interval;
  if (decision.timing !== "now" || !periodEnd || !resolved || resolved.priceCents === null || !interval) return null;
  const e = estimateProration({
    targetPriceCents: BILLING_PLANS[decision.target].priceCents,
    currentPriceCents: resolved.priceCents,
    currentInterval: interval,
    periodEnd,
    now,
  });
  return { amountCents: Math.max(0, e.estimateCents), currency: "USD", effectiveAt: now.toISOString() };
}

/**
 * BIL-8: the provider has no exact preview (`capabilities.planChangePreview` false), so the answer is always
 * `preview: null` with our local estimate for an upgrade charged now (the modal's existing `preview_unavailable`
 * path); a downgrade or a trial switch charges nothing today (`estimate: null`). No provider write.
 */
export async function previewPlanChange(viewer: Viewer, plan: PlanKey, deps: ActionDeps): Promise<PreviewResult> {
  const owned = await loadOwned(viewer, deps);
  const decision = decide(owned, plan, deps.now);
  return { preview: null, change: decision.kind, estimate: upgradeEstimate(owned, decision, deps.now) };
}

export async function cancelPlanChange(viewer: Viewer, deps: ActionDeps): Promise<{ membership: MembershipView }> {
  const owned = await loadOwned(viewer, deps);
  // The provider says whether a change is scheduled; when its snapshot does not say, the row's copy decides.
  const scheduled = owned.subscription.scheduledChange !== undefined ? !!owned.subscription.scheduledChange : !!viewer.billing.row?.scheduledPlanKey;
  if (!scheduled) {
    throw new ApiError("conflict", { message: "No plan change is scheduled.", details: { reason: "no_scheduled_change" } });
  }
  try {
    await deps.api.cancelPlanChange(owned.subscription.subscriptionId);
  } catch (err) {
    throw providerError(err, "error");
  }
  const membership = await refreshAfterWrite(viewer, owned.subscription.subscriptionId, deps);
  deps.after(() => captureMembershipEvent("scheduled_change_cancelled", {}, viewer.ref));
  return { membership };
}

// ── BIL-10 / BIL-11 cancel, resume ───────────────────────────────────────────────────────────────────────────────
const ENDED = new Set(["cancelled", "expired", "failed"]);

export async function cancelMembership(
  viewer: Viewer,
  body: { feedback: CancelFeedback; comment?: string; offerShown: CancelOffer },
  deps: ActionDeps,
): Promise<{ membership: MembershipView; message: string }> {
  const owned = await loadOwned(viewer, deps);
  const s = owned.subscription;
  if (s.cancelAtPeriodEnd) throw new ApiError("conflict", { message: "Your membership is already set to end.", details: { reason: "already_cancelling" } });
  if (ENDED.has(s.status)) throw new ApiError("conflict", { message: "This membership has already ended.", details: { reason: "ended" } });
  const comment = body.comment?.trim() || null;
  try {
    await deps.api.scheduleCancel(s.subscriptionId, { reason: body.feedback, comment });
  } catch (err) {
    throw providerError(err, "error");
  }
  const trial = isSubscriptionInTrial(s, deps.now);
  // The record behind "You cancelled on {date}" (§4.15; FIX-1 verify-1 m14): ids only, never the comment.
  await audit(null, {
    category: "BILLING",
    action: CANCEL_AUDIT_ACTION,
    actorKind: "USER",
    actorUserId: viewer.id,
    targetType: "subscription",
    targetId: s.subscriptionId,
    meta: { trial, reason: body.feedback },
  });
  const fresh = await refreshAfterWrite(viewer, s.subscriptionId, deps);
  const membership = fresh.state === "cancelling" ? { ...fresh, cancelledAt: deps.now.toISOString() } : fresh;
  deps.after(() =>
    captureMembershipEvent("cancel_confirmed", { reason: body.feedback, hasComment: !!comment, trial, offerShown: body.offerShown }, viewer.ref),
  );
  return {
    membership,
    message: trial ? "Your free trial is cancelled. You won't be charged." : "Your membership will end at the close of the current period.",
  };
}

export async function resumeMembership(viewer: Viewer, what: "cancellation" | "pause", deps: ActionDeps): Promise<{ membership: MembershipView; message: string }> {
  requireWebSubscription(viewer);
  if (what === "pause") return unpause(viewer, deps);
  const owned = await loadOwned(viewer, deps);
  const s = owned.subscription;
  if (ENDED.has(s.status) && !s.cancelAtPeriodEnd) {
    throw new ApiError("conflict", { message: "This membership has already ended. Start a new plan from the pricing page.", details: { reason: "ended" } });
  }
  if (!s.cancelAtPeriodEnd) throw new ApiError("conflict", { message: "Your membership is not set to end.", details: { reason: "nothing_to_resume" } });
  const wasTrial = isSubscriptionInTrial(s, deps.now);
  try {
    await deps.api.undoScheduledCancel(s.subscriptionId);
  } catch (err) {
    throw providerError(err, "error");
  }
  const membership = await refreshAfterWrite(viewer, s.subscriptionId, deps);
  deps.after(() => captureMembershipEvent("membership_resumed", { from: wasTrial ? "trial_cancelled" : "cancelling" }, viewer.ref));
  return { membership, message: wasTrial ? "Trial kept." : "Membership resumed." };
}

// ── BIL-12 pause, cancel pause, resume now (D6, §8.4) ────────────────────────────────────────────────────────────
function pauseOff(mode: PauseMode): ApiError | null {
  return mode === "off" ? new ApiError("conflict", { message: "Pausing is not available right now.", details: { reason: "not_active" } }) : null;
}

export async function pauseMembership(viewer: Viewer, months: number, deps: ActionDeps): Promise<{ membership: MembershipView; message: string }> {
  const mode = pauseModeOf(deps.env);
  const off = pauseOff(mode);
  if (off) throw off;
  const owned = await loadOwned(viewer, deps);
  // The decision runs on the provider's state applied to the row (§8.4 step 1).
  await applySubscriptionSnapshot(owned.subscription, { source: "api", userId: viewer.id, now: deps.now });
  const row = await readBillingRow(deps.db, viewer.id);
  const view = membershipViewOf(row, deps.now, deps.env);
  const decision = decidePause(view, { lastPausedAt: row.lastPausedAt ?? null, currentPeriodEnd: row.currentPeriodEnd }, deps.now);
  if (!decision.ok) {
    if (decision.reason === "past_due") throw new ApiError("payment_update_required", { message: "Update your payment method before pausing." });
    throw new ApiError("conflict", { message: PAUSE_REJECTION_MESSAGE[decision.reason], details: { reason: decision.reason } });
  }
  // Step 2 (defer): the provider's next charge moves to `until`; under `provider` the start edge pauses there.
  if (mode === "defer") {
    try {
      await deps.api.deferRenewal(owned.subscription.subscriptionId, decision.newNextBillingDate);
    } catch (err) {
      throw providerError(err, "error");
    }
  }
  // Steps 3-4: the window and both edge jobs in one transaction.
  const edges = pauseEdgeJobs(decision.from, decision.until);
  const written = await deps.db.$transaction(async (tx) => {
    const n = await tx.$executeRaw(Prisma.sql`UPDATE users SET "pausedFrom" = ${decision.from}, "pausedUntil" = ${decision.until},
      "lastPausedAt" = ${deps.now} WHERE id = ${viewer.id} AND "pausedFrom" IS NULL`);
    if (n !== 1) return 0;
    for (const e of edges) await tx.$executeRaw(pauseEdgeJobSql(viewer.id, e.edge, e.runAt));
    return n;
  });
  if (written !== 1) {
    // Two clicks raced (the idempotency key covers a replay): put the provider back only if this call moved it.
    throw new ApiError("conflict", { message: "Your membership is already paused.", details: { reason: "already_paused" } });
  }
  deps.after(() => kickAt(edges[0]!.runAt, "pause_edge"));
  deps.after(() => captureMembershipEvent("membership_paused", { months }, viewer.ref));
  const membership = await membershipFromDb(deps, viewer.id);
  return { membership, message: "Membership paused." };
}

const PAUSE_REJECTION_MESSAGE: Record<"trial_active" | "already_cancelling" | "already_paused" | "paused_recently" | "not_active", string> = {
  trial_active: "A trial can't be paused.",
  already_cancelling: "Resume your membership before pausing it.",
  already_paused: "Your membership is already paused.",
  paused_recently: "You can pause once a year.",
  not_active: "Only an active membership can be paused.",
};

/** The queued edge jobs of a window (their dedupe keys carry the edge's UTC day). */
function edgeKeys(userId: bigint, from: Date, until: Date): string[] {
  return [pauseEdgeDedupeKey(userId, "start", utcDay(from)), pauseEdgeDedupeKey(userId, "end", utcDay(new Date(until.getTime() + PAUSE_END_EDGE_DELAY_MS)))];
}

async function unpause(viewer: Viewer, deps: ActionDeps): Promise<{ membership: MembershipView; message: string }> {
  const mode = pauseModeOf(deps.env);
  const row = await readBillingRow(deps.db, viewer.id);
  const window = { pausedFrom: row.pausedFrom ?? null, pausedUntil: row.pausedUntil ?? null };
  const decision = decideUnpause(window, deps.now);
  if (!decision.ok) throw new ApiError("conflict", { message: "Your membership is not paused.", details: { reason: "nothing_to_resume" } });
  const subscriptionId = row.subscriptionId;
  if (!subscriptionId) throw new ApiError("not_found", { message: "You do not have a membership yet.", details: { reason: "no_subscription" } });
  try {
    if (decision.kind === "cancel_pause" && mode !== "provider") await deps.api.deferRenewal(subscriptionId, decision.nextBillingDate);
    if (decision.kind === "resume_now" && mode === "provider") await deps.api.setProviderPause(subscriptionId, false);
  } catch (err) {
    throw providerError(err, "error");
  }
  const keys = edgeKeys(viewer.id, window.pausedFrom!, window.pausedUntil!);
  await deps.db.$transaction(async (tx) => {
    // Cancelling a pause before it starts gives the year's pause back; resuming early keeps it used.
    if (decision.kind === "cancel_pause") {
      await tx.$executeRaw(Prisma.sql`UPDATE users SET "pausedFrom" = NULL, "pausedUntil" = NULL, "lastPausedAt" = NULL WHERE id = ${viewer.id}`);
    } else {
      await tx.$executeRaw(Prisma.sql`UPDATE users SET "pausedFrom" = NULL, "pausedUntil" = NULL WHERE id = ${viewer.id}`);
    }
    await tx.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "dedupeKey" IN (${Prisma.join(keys)}) AND status = 'QUEUED'`);
  });
  const months = 1;
  if (decision.kind === "resume_now") {
    // Access is back now: the claims (paused → false) and every open tab.
    const sync = getRouteDeps().syncClaims;
    deps.after(() => sync(viewer.id));
    deps.after(() => emitLocalChange(deps.db, viewer.id, viewer.ref, new Date(), "pause_end"));
    deps.after(() => captureMembershipEvent("membership_resumed_now", { months }, viewer.ref));
  } else {
    deps.after(() => captureMembershipEvent("membership_pause_cancelled", { months }, viewer.ref));
  }
  const membership = await membershipFromDb(deps, viewer.id);
  return { membership, message: decision.kind === "resume_now" ? "Membership resumed." : "Pause cancelled." };
}

// ── BIL-13 payment method, BIL-14 portal ─────────────────────────────────────────────────────────────────────────
/**
 * The absolute return URL of a provider page (security review L9): BILLING_RETURN_ORIGIN's origin, else the canonical
 * site — the checkout's own rule (lib/billing/checkout.ts `origin`), never the request's Host.
 */
export function billingReturnUrl(path: string, env: Readonly<Record<string, string | undefined>>): string {
  return `${resolveAppOrigin({ BILLING_RETURN_ORIGIN: env.BILLING_RETURN_ORIGIN }, BASE_URL)}${path}`;
}

/**
 * BIL-13. The card is updated in the provider's portal (`capabilities.paymentMethodUpdate` "portal"): a portal session
 * for the member's own customer that returns to `/settings/membership?payment=updated` (the page then makes one
 * `POST /api/billing/refresh`). No expiry is reported (null).
 */
export async function paymentMethodLink(viewer: Viewer, deps: ActionDeps): Promise<{ paymentLink: string; expiresOn: string | null }> {
  const store = storeOf(viewer.billing.subscriptionId);
  if (store) throw managedByStoreRefusal(store);
  const customerId = viewer.billing.billingCustomerId;
  if (!customerId) throw new ApiError("not_found", { message: "You do not have a membership yet.", details: { reason: "no_subscription" } });
  try {
    const { url } = await deps.api.portalSession(customerId, billingReturnUrl(PAYMENT_RETURN_PATH, deps.env));
    return { paymentLink: url, expiresOn: null };
  } catch (err) {
    throw providerError(err, "error");
  }
}

/**
 * BIL-14: a portal session for the viewer's own customer (from the users row, never the request). The return URL is an
 * allow-listed path (`returnPath` when it is one, else the membership page) on the billing return origin.
 */
export async function portalUrl(
  viewer: Viewer,
  api: BillingProvider,
  options: { env: Readonly<Record<string, string | undefined>>; returnPath?: string | null },
): Promise<string> {
  const customerId = viewer.billing.billingCustomerId;
  if (!customerId) throw new ApiError("not_found", { message: "There is no billing account yet.", details: { reason: "no_customer" } });
  const path = safeActivationPath(options.returnPath) ?? MEMBERSHIP_PATH;
  try {
    return (await api.portalSession(customerId, billingReturnUrl(path, options.env))).url;
  } catch (err) {
    throw providerError(err, "error");
  }
}

// ── INT-P2 pause edge, INT-P3 customer sync ──────────────────────────────────────────────────────────────────────
/**
 * INT-P2 (§8.4 "Edges"): `start` — the window began: claims (entitled false, paused true), `entitlement:changed
 * {cause:"pause_start"}`, and under `PAUSE_MODE=provider` the provider's own pause. `end` (until + 6 h) — when no renewal
 * webhook cleared the window, read the provider (BIL-15's function), clear the window, claims, `pause_end`.
 */
export async function applyPauseEdge(userRef: string, edge: "start" | "end", deps: ActionDeps): Promise<{ state: string }> {
  const rows = await deps.db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE "referenceId" = ${userRef}`);
  const userId = rows[0]?.id;
  if (userId === undefined) throw new ApiError("not_found", { message: "No such member." });
  const row = await readBillingRow(deps.db, userId);
  const mode = pauseModeOf(deps.env);
  const sync = getRouteDeps().syncClaims;
  if (!row.pausedFrom || !row.pausedUntil) {
    // Cancelled or already cleared by a renewal: nothing to do.
    return { state: membershipViewOf(row, deps.now, deps.env).state };
  }
  // A lifetime purchase has no subscription at the provider (its subscriptionId is an order), nor has a store's: only
  // the local window.
  const subscriptionId = row.planInterval === LIFETIME_INTERVAL || storeOf(row.subscriptionId) ? null : row.subscriptionId;
  if (edge === "start") {
    if (mode === "provider" && subscriptionId) {
      try {
        await deps.api.setProviderPause(subscriptionId, true);
      } catch (err) {
        throw providerError(err, "error");
      }
    }
    await sync(userId);
    await emitLocalChange(deps.db, userId, userRef, deps.now, "pause_start");
    return { state: membershipViewOf(row, deps.now, deps.env).state };
  }
  if (subscriptionId) {
    try {
      if (mode === "provider") await deps.api.setProviderPause(subscriptionId, false);
      const fresh = await deps.api.retrieveSubscription(subscriptionId, { timeoutMs: RETRIEVE_TIMEOUT_MS });
      await applySubscriptionSnapshot(fresh, { source: "api", userId, now: deps.now });
    } catch (err) {
      throw providerError(err, "refresh");
    }
  }
  await deps.db.$executeRaw(Prisma.sql`UPDATE users SET "pausedFrom" = NULL, "pausedUntil" = NULL WHERE id = ${userId} AND "pausedUntil" <= ${deps.now}`);
  await sync(userId);
  await emitLocalChange(deps.db, userId, userRef, deps.now, "pause_end");
  return { state: await membershipFromDb(deps, userId).then((v) => v.state) };
}

/** INT-P3: the member's current email on the provider's customer. */
export async function syncCustomerEmail(userRef: string, deps: Pick<ActionDeps, "api" | "db">): Promise<{ status: "done" | "skipped" }> {
  const rows = await deps.db.$queryRaw<{ email: string | null; billingCustomerId: string | null }[]>(
    Prisma.sql`SELECT email, "billingCustomerId" FROM users WHERE "referenceId" = ${userRef}`,
  );
  const row = rows[0];
  if (!row) throw new ApiError("not_found", { message: "No such member." });
  if (!row.billingCustomerId || !row.email) return { status: "skipped" };
  try {
    await deps.api.updateCustomerEmail(row.billingCustomerId, row.email);
  } catch (err) {
    throw providerError(err, "error");
  }
  return { status: "done" };
}
