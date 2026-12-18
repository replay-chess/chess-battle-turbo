// The membership actions under `account-v3` (phase-10 plan §7.1 BIL-7…15, INT-P2/P3, §7.3, §8.3-8.5; D6). Every
// provider call goes through the provider seam (`BillingProviderApi`, lib/billing/dodo-api.ts: provider-neutral names,
// the upstream mock in tests); every subscription write lands through P1's compare-and-set
// (`applySubscriptionSnapshot`, with the provider object's own time as the event time); every response carries the
// re-derived `MembershipView` read back from the users row.
//
// Errors are route() errors: 404 `not_found {reason}`, 409 `conflict {reason}` (the §5.6 reasons), 402
// `payment_update_required` (past due), 502 `upstream_unavailable {kind, provider:"billing"}` (provider down; a
// failed refresh after a write that landed carries the stored view in `details.membership`), 503 `not_configured`.
import "server-only";
import type { MembershipView } from "@repo/contracts/http/billing";
import type { CancelFeedback, CancelOffer, PauseMode } from "@repo/contracts/http/billing.plain";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { entitlementOf, isPaywallEnabled } from "@/lib/auth/membership";
import type { Viewer, ViewerBillingRow } from "@/lib/auth/viewer";
import { kickAt, pauseEdgeJobSql, utcDay } from "@/lib/notify/jobs.server";
import { appUrl } from "@/lib/site-url";
import { billingProviderApi, type BillingProviderApi, type DodoSubscription } from "./dodo-api";
import { applySubscriptionSnapshot, summarizeUserEntitlement } from "./entitlement";
import { pickPrimarySubscription, providerTimeOf } from "./entitlement-rules";
import { captureMembershipEvent } from "./membership-events.server";
import { CANCEL_AUDIT_ACTION, MEMBERSHIP_ROW_SELECT, membershipViewOf, pauseModeOf } from "./membership.server";
import { decidePause, decideUnpause, pauseEdgeJobs, PAUSE_END_EDGE_DELAY_MS } from "./pause-rules";
import { BILLING_PLANS, resolvePlanFromProductId, type PlanKey } from "./plans";
import { BillingNotConfiguredError, getProductCatalog, getProductIdForPlan } from "./products";
import { decidePlanChange, isPlanChangeRejection, mapPlanChangePreview, type CurrentPlanKey, type PlanChangePreview } from "./subscription-action-rules";
import { isSubscriptionInTrial } from "./trial-rules";
import { estimateProration } from "./proration-estimate";
import { pauseEdgeDedupeKey } from "@repo/contracts/internal/jobs";
import { audit } from "@/lib/audit";

/** BIL-8: the provider preview gives up after this long (the modal then shows `preview_unavailable`). */
export const PREVIEW_TIMEOUT_MS = 4_000;
/** BIL-15 / reconcile / INT-P2: one subscription read. */
export const RETRIEVE_TIMEOUT_MS = 8_000;
/** BIL-13: where the provider sends the member back after the card update. */
export const PAYMENT_RETURN_PATH = "/settings/membership?payment=updated";

type Db = {
  $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T>;
  $executeRaw(query: Prisma.Sql): Promise<number>;
  $transaction<T>(fn: (tx: { $executeRaw(query: Prisma.Sql): Promise<number> }) => Promise<T>): Promise<T>;
};

export type ActionDeps = {
  api: BillingProviderApi;
  db: Db;
  now: Date;
  after: (task: () => unknown) => void;
  env: Readonly<Record<string, string | undefined>>;
};

/** The provider seam, or 503 `not_configured` (no key in this environment). */
export async function requireBillingApi(): Promise<BillingProviderApi> {
  const api = await billingProviderApi();
  if (!api) throw new ApiError("not_configured", { message: "Billing is not available right now.", details: { provider: "billing" } });
  return api;
}

/** Production deps for a route (prisma, route()'s after, the request clock). */
export async function actionDeps(now: Date): Promise<ActionDeps> {
  const [{ prisma }, api] = await Promise.all([import("@/lib/prisma"), requireBillingApi()]);
  const routeDeps = getRouteDeps();
  return { api, db: prisma as unknown as Db, now, after: routeDeps.after, env: routeDeps.env };
}

// ── Errors ───────────────────────────────────────────────────────────────────────────────────────────────────────
function providerStatus(err: unknown): number | null {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

function providerMessage(err: unknown): string | null {
  const body = (err as { error?: { message?: unknown } } | null)?.error;
  if (body && typeof body.message === "string" && body.message) return body.message.slice(0, 280);
  return null;
}

function isTimeout(err: unknown): boolean {
  const name = err instanceof Error ? err.name : "";
  return /timeout/i.test(name) || (err as { code?: unknown } | null)?.code === "ETIMEDOUT";
}

/** A provider failure as a route error. A 4xx (not auth) is the provider's answer → `conflict {reason}`. */
export function providerError(err: unknown, kind: "error" | "timeout" | "refresh", declinedReason?: "payment_declined"): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof BillingNotConfiguredError) return new ApiError("not_configured", { message: "This plan is not available right now." });
  const status = providerStatus(err);
  if (declinedReason && status !== null && status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 404) {
    return new ApiError("conflict", { message: providerMessage(err) ?? "The payment was declined.", details: { reason: declinedReason } });
  }
  return new ApiError("upstream_unavailable", {
    message: "Our payment provider did not answer. Nothing changed.",
    details: { kind: isTimeout(err) ? "timeout" : kind, provider: "billing" },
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

export type Owned = { subscription: DodoSubscription; planKey: CurrentPlanKey; customerId: string };

/**
 * The viewer's subscription, fresh from the provider, proven to be theirs: its customer must be the one on the users
 * row (the email self-heal links it the first time, as P4's getOwnedSubscription did).
 */
export async function loadOwned(viewer: Viewer, deps: ActionDeps): Promise<Owned> {
  const subscriptionId = viewer.billing.subscriptionId;
  if (!subscriptionId) throw new ApiError("not_found", { message: "You do not have a membership yet.", details: { reason: "no_subscription" } });
  let subscription: DodoSubscription;
  try {
    subscription = await deps.api.retrieveSubscription(subscriptionId);
  } catch (err) {
    throw providerError(err, "error");
  }
  let customerId = viewer.billing.dodoCustomerId;
  const subCustomer = subscription.customer?.customer_id ?? null;
  if (!customerId && subCustomer && viewer.billing.email && subscription.customer.email.toLowerCase() === viewer.billing.email.toLowerCase()) {
    const linked = await deps.db.$executeRaw(
      Prisma.sql`UPDATE users SET "dodoCustomerId" = ${subCustomer} WHERE id = ${viewer.id} AND "dodoCustomerId" IS NULL`,
    );
    if (linked === 1) customerId = subCustomer;
  }
  if (!customerId || subCustomer !== customerId) {
    throw new ApiError("not_found", { message: "This membership is not linked to your account.", details: { reason: "no_subscription" } });
  }
  return {
    subscription,
    customerId,
    planKey: resolvePlanFromProductId(subscription.product_id, getProductCatalog())?.planKey ?? null,
  };
}

/**
 * After a provider write: read the subscription again and apply it with the compare-and-set (the webhook that follows
 * is then a no-op), sync the Clerk claims when the row changed, and answer the re-derived view. When the read fails
 * the write still happened: 502 `upstream_unavailable {kind:"refresh"}` with the stored view.
 */
export async function refreshAfterWrite(viewer: Viewer, subscriptionId: string, deps: ActionDeps): Promise<MembershipView> {
  try {
    const fresh = await deps.api.retrieveSubscription(subscriptionId);
    const outcome = await applySubscriptionSnapshot(fresh, { source: "api", userId: viewer.id, eventTime: providerTimeOf(fresh), now: deps.now });
    if (outcome.changed) {
      const sync = getRouteDeps().syncClaims;
      deps.after(() => sync(viewer.id));
    }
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
    entitlement: entitlementOf(summary, { role: row.role, dodoCustomerId: row.dodoCustomerId, now, paywallEnabled: isPaywallEnabled() }),
    subscriptionUpdatedAt: row.subscriptionUpdatedAt ? row.subscriptionUpdatedAt.toISOString() : null,
    cause,
  });
}

function isPastDue(status: string | null | undefined): boolean {
  return status === "on_hold" || status === "past_due";
}

// ── BIL-15 refresh (the P10 half) ────────────────────────────────────────────────────────────────────────────────
export type RefreshOutcome = { membership: MembershipView; refreshed: boolean; changed: boolean };

/**
 * BIL-15: retrieve the member's one subscription (or, without one, the customer's primary), apply it with the provider
 * object's own time, derive again. A provider failure answers 502 `{kind:"refresh"}` with the stored view.
 */
export async function refreshFromProvider(viewer: Viewer, deps: ActionDeps): Promise<RefreshOutcome> {
  let snapshot: DodoSubscription | null = null;
  try {
    if (viewer.billing.subscriptionId) {
      snapshot = await deps.api.retrieveSubscription(viewer.billing.subscriptionId);
    } else if (viewer.billing.dodoCustomerId) {
      snapshot = pickPrimarySubscription(await deps.api.listSubscriptions(viewer.billing.dodoCustomerId), deps.now) as DodoSubscription | null;
    }
  } catch (err) {
    const membership = await membershipFromDb(deps, viewer.id);
    throw new ApiError("upstream_unavailable", {
      message: "Couldn't reach our payment provider. Your plan is not affected.",
      details: { kind: "refresh", provider: "billing", membership },
      cause: err,
    });
  }
  let changed = false;
  if (snapshot) {
    const outcome = await applySubscriptionSnapshot(snapshot, { source: "api", userId: viewer.id, eventTime: providerTimeOf(snapshot), now: deps.now });
    changed = outcome.changed;
    if (changed) {
      const sync = getRouteDeps().syncClaims;
      deps.after(() => sync(viewer.id));
    }
  }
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
  if (owned.subscription.cancel_at_next_billing_date) {
    throw new ApiError("conflict", { message: "Resume your membership before changing plans.", details: { reason: "not_active" } });
  }
  // fix-r10 item 3: an active plan whose period end has passed (the renewal is not confirmed yet). A prorated upgrade
  // would credit nothing and charge the full new price beside the pending renewal; a switch at renewal would be dated
  // in the past. Refused until the renewal lands and the period moves on (outside a trial, which ends on its own date).
  const periodEnd = owned.subscription.next_billing_date ? new Date(owned.subscription.next_billing_date).getTime() : NaN;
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
  let paymentLink: string | null;
  try {
    ({ paymentLink } = await deps.api.changePlan(owned.subscription.subscription_id, {
      productId: getProductIdForPlan(decision.target),
      billing: decision.prorationBillingMode,
      effectiveAt: decision.effectiveAt,
    }));
  } catch (err) {
    throw providerError(err, "error", "payment_declined");
  }
  const membership = await refreshAfterWrite(viewer, owned.subscription.subscription_id, deps);
  const target = BILLING_PLANS[decision.target].label.toLowerCase();
  const message = paymentLink
    ? "Complete the payment to finish switching plans."
    : decision.kind === "downgrade"
      ? `You will switch to the ${target} plan on your next renewal date.`
      : `You are now on the ${target} plan.`;
  const from = owned.planKey === "monthly" || owned.planKey === "yearly" ? owned.planKey : "legacy";
  deps.after(() => captureMembershipEvent("plan_switch_confirmed", { from, to: decision.target, kind: decision.kind, trial: inTrial, amountCents: null }, viewer.ref));
  return { membership, message, change: decision.kind, paymentLink };
}

export type PreviewResult = {
  preview: PlanChangePreview | null;
  change: "upgrade" | "downgrade";
  estimate: { amountCents: number; currency: "USD"; effectiveAt: string } | null;
};

/** BIL-8: a downgrade or a trial switch charges nothing today (no provider call); an upgrade asks the provider (4 s). */
export async function previewPlanChange(viewer: Viewer, plan: PlanKey, deps: ActionDeps): Promise<PreviewResult> {
  const owned = await loadOwned(viewer, deps);
  const decision = decide(owned, plan, deps.now);
  const periodEnd = owned.subscription.next_billing_date ? new Date(owned.subscription.next_billing_date) : null;
  const currentPrice = resolvePlanFromProductId(owned.subscription.product_id, getProductCatalog())?.priceCents ?? null;
  const interval = owned.subscription.payment_frequency_interval === "Year" ? "year" : "month";
  const estimate =
    decision.prorationBillingMode === "prorated_immediately" && periodEnd && currentPrice !== null
      ? (() => {
          const e = estimateProration({
            targetPriceCents: BILLING_PLANS[decision.target].priceCents,
            currentPriceCents: currentPrice,
            currentInterval: interval,
            periodEnd,
            now: deps.now,
          });
          return { amountCents: e.estimateCents, currency: "USD" as const, effectiveAt: deps.now.toISOString() };
        })()
      : null;
  if (decision.prorationBillingMode === "do_not_bill") return { preview: null, change: decision.kind, estimate: null };
  let raw;
  try {
    raw = await deps.api.previewPlanChange(
      owned.subscription.subscription_id,
      { productId: getProductIdForPlan(decision.target), billing: decision.prorationBillingMode, effectiveAt: decision.effectiveAt },
      { timeoutMs: PREVIEW_TIMEOUT_MS },
    );
  } catch (err) {
    throw providerError(err, "timeout");
  }
  const catalog = getProductCatalog();
  const preview = mapPlanChangePreview(raw, (productId) => {
    const r = resolvePlanFromProductId(productId, catalog);
    return { planKey: r?.planKey ?? null, interval: r?.interval ?? null, priceCents: r?.priceCents ?? null };
  });
  return { preview, change: decision.kind, estimate };
}

export async function cancelPlanChange(viewer: Viewer, deps: ActionDeps): Promise<{ membership: MembershipView }> {
  const owned = await loadOwned(viewer, deps);
  if (!owned.subscription.scheduled_change) {
    throw new ApiError("conflict", { message: "No plan change is scheduled.", details: { reason: "no_scheduled_change" } });
  }
  try {
    await deps.api.cancelPlanChange(owned.subscription.subscription_id);
  } catch (err) {
    throw providerError(err, "error");
  }
  const membership = await refreshAfterWrite(viewer, owned.subscription.subscription_id, deps);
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
  if (s.cancel_at_next_billing_date) throw new ApiError("conflict", { message: "Your membership is already set to end.", details: { reason: "already_cancelling" } });
  if (ENDED.has(String(s.status))) throw new ApiError("conflict", { message: "This membership has already ended.", details: { reason: "ended" } });
  const comment = body.comment?.trim() || undefined;
  try {
    await deps.api.scheduleCancel(s.subscription_id, { feedback: body.feedback, comment });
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
    targetId: s.subscription_id,
    meta: { trial, reason: body.feedback },
  });
  const fresh = await refreshAfterWrite(viewer, s.subscription_id, deps);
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
  if (what === "pause") return unpause(viewer, deps);
  const owned = await loadOwned(viewer, deps);
  const s = owned.subscription;
  if (ENDED.has(String(s.status)) && !s.cancel_at_next_billing_date) {
    throw new ApiError("conflict", { message: "This membership has already ended. Start a new plan from the pricing page.", details: { reason: "ended" } });
  }
  if (!s.cancel_at_next_billing_date) throw new ApiError("conflict", { message: "Your membership is not set to end.", details: { reason: "nothing_to_resume" } });
  const wasTrial = isSubscriptionInTrial(s, deps.now);
  try {
    await deps.api.undoScheduledCancel(s.subscription_id);
  } catch (err) {
    throw providerError(err, "error");
  }
  const membership = await refreshAfterWrite(viewer, s.subscription_id, deps);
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
  await applySubscriptionSnapshot(owned.subscription, { source: "api", userId: viewer.id, eventTime: providerTimeOf(owned.subscription), now: deps.now });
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
      await deps.api.deferRenewal(owned.subscription.subscription_id, decision.newNextBillingDate);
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
 * BIL-13. The return URL is this request's own origin (the deployment the member is on: dev, prod, a test build), else
 * the configured site URL.
 */
export async function paymentMethodLink(viewer: Viewer, deps: ActionDeps, origin?: string | null): Promise<{ paymentLink: string; expiresOn: string | null }> {
  const owned = await loadOwned(viewer, deps);
  const returnUrl = origin ? `${origin}${PAYMENT_RETURN_PATH}` : appUrl(PAYMENT_RETURN_PATH);
  try {
    const link = await deps.api.paymentMethodUpdateLink(owned.subscription.subscription_id, returnUrl);
    return { paymentLink: link.paymentLink, expiresOn: link.expiresOn ? new Date(link.expiresOn).toISOString() : null };
  } catch (err) {
    throw providerError(err, "error");
  }
}

export async function portalUrl(viewer: Viewer, api: BillingProviderApi): Promise<string> {
  const customerId = viewer.billing.dodoCustomerId;
  if (!customerId) throw new ApiError("not_found", { message: "There is no billing account yet.", details: { reason: "no_customer" } });
  try {
    return (await api.portalSession(customerId)).url;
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
  if (edge === "start") {
    if (mode === "provider" && row.subscriptionId) {
      try {
        await deps.api.setProviderPause(row.subscriptionId, true);
      } catch (err) {
        throw providerError(err, "error");
      }
    }
    await sync(userId);
    await emitLocalChange(deps.db, userId, userRef, deps.now, "pause_start");
    return { state: membershipViewOf(row, deps.now, deps.env).state };
  }
  if (row.subscriptionId) {
    try {
      if (mode === "provider") await deps.api.setProviderPause(row.subscriptionId, false);
      const fresh = await deps.api.retrieveSubscription(row.subscriptionId);
      await applySubscriptionSnapshot(fresh, { source: "api", userId, eventTime: providerTimeOf(fresh), now: deps.now });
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
  const rows = await deps.db.$queryRaw<{ email: string | null; dodoCustomerId: string | null }[]>(
    Prisma.sql`SELECT email, "dodoCustomerId" FROM users WHERE "referenceId" = ${userRef}`,
  );
  const row = rows[0];
  if (!row) throw new ApiError("not_found", { message: "No such member." });
  if (!row.dodoCustomerId || !row.email) return { status: "skipped" };
  try {
    await deps.api.updateCustomerEmail(row.dodoCustomerId, row.email);
  } catch (err) {
    throw providerError(err, "error");
  }
  return { status: "done" };
}
