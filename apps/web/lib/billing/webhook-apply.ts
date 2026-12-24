// The billing webhook pipeline (provider-neutral): one verified, first-seen delivery, already mapped by the adapter to a
// BillingEvent, becomes row writes and provider calls. The route (app/api/webhook/billing/route.ts) verifies, claims the
// delivery id and runs `handleBillingEvent` inside processWebhook; the outcome lands on webhook_events and drives the
// after() side effects (Clerk claims, emits, P10 producers).
//
//   subscription   the compare-and-set apply (entitlement.ts). A duplicate entitled subscription is cancelled at its
//                  period end (trial: never charged) and audited; one that sits beside a lifetime purchase (superseded)
//                  is settled like a lifetime upgrade: cancelled now while it is not over, the unused days of its paid
//                  month and every charge made after the lifetime order refunded. `paymentFailed` (renewal failed) or a
//                  never-started subscription records the failure.
//   order          a lifetime order grants/revokes lifetime (applyLifetimeOrder; a $0 one grants nothing); the
//                  lifetime upgrade then settles every subscription of the customer (see endSubscriptionsForLifetime).
//                  A paid charge (> 0) clears a payment failure (P10) and releases the import backlog. A FULLY refunded
//                  subscription order ends that subscription now and applies the provider's fresh state (access ends).
//   refund         succeeded → the order is re-read from the provider and handled as above (covers a missed
//                  order.refunded); a `guarantee` refund records the one money-back per person; audit.
//   dispute        lost / prevented on a lifetime order → revoked; audit (the provider ends subscriptions itself).
//   checkout       failed → the failure is recorded (an open activation page answers `failed`).
//
// Every provider call that changes money or access runs at most once per object: an effect claim (`effect:<name>:<id>`)
// in webhook_events is taken first, finished `applied` after the call, `error` on a failure (so the provider's retry of
// the delivery re-admits it). A claim another attempt still holds (inside the lease) throws WebhookInFlightError: the
// delivery answers 503 and the provider's retry finishes the work if that attempt died (security review M1). Provider
// failures throw (the route answers 500 and the provider retries the delivery).
//
// The provider wants an answer within 10 s, so a delivery's provider calls share one budget (providerBudget): one
// attempt each (no read retry), ≤ 3 s per call, 8 s in all; once spent, a retryable timeout. A killed or timed-out
// attempt is completed by a later retry and no money effect runs twice (the claims, and refunds checked against the
// order's refunded amount read fresh on every attempt).
import { WebhookInFlightError, type WebhookOutcome } from "@/lib/webhooks/record";
import type { ApplyOutcome, LifetimeOutcome } from "./entitlement";
import { isEntitled } from "./entitlement-rules";
import { MONEY_BACK_DAYS } from "./copy";
import { addMonthsUtc } from "./pause-rules";
import {
  BillingProviderError,
  type BillingEvent,
  type BillingProvider,
  type CallOptions,
  type OrderSnapshot,
  type SubscriptionSnapshot,
} from "./providers/types";
import { storeOf } from "./stores/ids";

const DAY_MS = 86_400_000;

/** An effect claim without an outcome keeps other attempts out this long: just over the route's maxDuration (15 s). */
export const EFFECT_LEASE_SEC = 30;
/** Per provider call inside the webhook. */
export const WEBHOOK_CALL_TIMEOUT_MS = 3_000;
/** All provider calls of one delivery: the provider's answer window is 10 s. */
export const WEBHOOK_PROVIDER_BUDGET_MS = 8_000;
/** Below this, a call cannot finish: the budget is spent. */
const MIN_CALL_MS = 250;

/** Statuses after which a subscription never charges again. */
const ENDED: ReadonlySet<string> = new Set(["cancelled", "expired", "failed"]);
/** The charges that pay for a period (a plan-change proration charge does not). */
const PERIOD_CHARGE_KINDS: ReadonlySet<string> = new Set(["subscription_create", "subscription_cycle"]);

/** The outcome stored on webhook_events, plus what the route's after() needs. */
export type BillingOutcome = WebhookOutcome & {
  userRef?: string | null;
  /** A payment failure was recorded for this user → `entitlement:changed {paymentFailed: true}`, PAYMENT_FAILED. */
  paymentFailed?: boolean;
  /** A paid charge (> 0) for this user at this provider time → the P10 failure clear and the backlog release. */
  paidAt?: Date | null;
  /** The provider customer (billing-details cache purge). */
  customerId?: string | null;
  /** A trialing subscription snapshot landed: its trial end (P10 TRIAL_ENDING producer). */
  trialEndsAt?: Date | null;
  /** Audit rows to write in after() (ids only). */
  audits?: { action: string; targetType: string; targetId: string | null }[];
};

/** `users.lastPaymentFailureReason` is VARCHAR(120): a provider error code, folded to a safe token. */
export function failureReasonOf(raw: string | null | undefined, fallback: string): string {
  const token = (raw ?? "").trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "");
  return (token || fallback).slice(0, 120);
}

/** Plan 7.5.3: the failure time only moves forward, and never past a newer recorded success (P10 verify-2 C1). */
export const RECORD_FAILURE_SQL = `UPDATE users SET "lastPaymentFailedAt" = $2::timestamp(3), "lastPaymentFailureReason" = $3
WHERE id = $1 AND ("lastPaymentFailedAt" IS NULL OR "lastPaymentFailedAt" < $2::timestamp(3))
  AND ("lastPaymentSucceededAt" IS NULL OR "lastPaymentSucceededAt" < $2::timestamp(3))`;

/** The member of a provider object by our reference (the customer's external id), then the stored customer id. */
export const RESOLVE_BILLING_USER_SQL = `SELECT id, "referenceId", "billingCustomerId" FROM users
WHERE "referenceId" = $1 OR "billingCustomerId" = $2
ORDER BY ("referenceId" = $1) IS TRUE DESC, id LIMIT 2`;

/** Plan 7.5.3: an INITIAL import run exists and no backlog job was ever queued for the user. */
export const BACKLOG_PENDING_SQL = `SELECT EXISTS (SELECT 1 FROM import_runs r WHERE r."userId" = $1 AND r.trigger = 'INITIAL')
   AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j."userId" = $1 AND j.kind = 'ANALYZE_GAME' AND j.priority = $2) AS pending`;

/** The first paid charge of a member (> 0, any product): the money-back window starts there. */
export type MemberRef = { id: bigint; referenceId: string; billingCustomerId: string | null };

export interface WebhookApplyDeps {
  provider: string;
  /** The provider API (cancel, refund, reads); null when the access token is not configured. */
  api: BillingProvider | null;
  applySnapshot(snapshot: SubscriptionSnapshot, options: { source: "webhook"; provider: string }): Promise<ApplyOutcome>;
  applyLifetime(order: OrderSnapshot, options: { source: "webhook"; provider: string }): Promise<LifetimeOutcome>;
  /** Is this product id our lifetime product / a product we sell? */
  productKeyOf(productId: string | null): "monthly" | "yearly" | "lifetime" | null;
  resolveUser(keys: { customerRef: string | null; customerId: string | null }): Promise<MemberRef | null>;
  recordFailure(userId: bigint, at: Date, reason: string): Promise<number>;
  backlogPending(userId: bigint): Promise<boolean>;
  /** Takes the effect claim `effect:<key>`: `claimed` (run it), `done` (it has an outcome) or `in_flight`. */
  claimEffect(key: string): Promise<EffectClaim>;
  finishEffect(key: string, ok: boolean, userId: bigint | null): Promise<void>;
  /** users.moneyBackRefundedAt + trial_ledger.moneyBackAt (only forward-filled, once). */
  recordMoneyBack(userId: bigint, at: Date): Promise<void>;
  report(action: string, userId: bigint | null, targetId: string | null, meta?: Record<string, string | number | boolean>): Promise<void>;
  warn(message: string, context: Record<string, string>): void;
  /** A Sentry error an operator must look at (ids only: the delivery id, the object id, its kind). */
  alert(message: string, context: Record<string, string>): void;
  /** The options of the next provider call (the delivery's budget); throws a retryable timeout once it is spent. */
  callOptions?: () => CallOptions;
  now(): Date;
}

export type EffectClaim = "claimed" | "done" | "in_flight";

/**
 * The provider budget of one delivery (security review M1): each call gets `retry: false` and at most `perCallMs`, never
 * past the deadline; once less than a usable slice is left, a BillingProviderError `timeout` (the route answers 500 and
 * the provider's retry continues the work). One per delivery, never shared across requests.
 */
export function providerBudget(
  totalMs: number = WEBHOOK_PROVIDER_BUDGET_MS,
  perCallMs: number = WEBHOOK_CALL_TIMEOUT_MS,
  clock: () => number = Date.now,
): () => CallOptions {
  const deadline = clock() + totalMs;
  return () => {
    const left = deadline - clock();
    if (left < MIN_CALL_MS) throw new BillingProviderError("webhook provider budget spent", "timeout");
    return { timeoutMs: Math.min(perCallMs, left), retry: false };
  };
}

const call = (deps: WebhookApplyDeps): CallOptions => deps.callOptions?.() ?? {};

function outcomeFromApply(result: ApplyOutcome): BillingOutcome {
  switch (result.status) {
    case "applied":
      return { status: "applied", changed: result.changed, userId: result.userId, userRef: result.userRef };
    case "stale":
      return { status: "stale", changed: false, userId: result.userId, userRef: result.userRef };
    case "unmatched":
      return { status: "unmatched", changed: false };
    case "foreign_product":
      return { status: "ignored", changed: false, error: "foreign_product" };
    case "error":
      return { status: "error", changed: false, userId: result.userId, userRef: result.userRef, error: result.error };
    case "duplicate":
      return { status: "ignored", changed: false, userId: result.userId, userRef: result.userRef, error: "duplicate_subscription" };
    case "superseded":
      return { status: "ignored", changed: false, userId: result.userId, userRef: result.userRef, error: "superseded_by_lifetime" };
    case "zero_amount":
      return { status: "ignored", changed: false, error: "zero_amount" };
  }
}

/**
 * Runs a money/access-changing provider call at most once for `key`. `done` → false; still in flight in another attempt
 * → WebhookInFlightError (never "done": that attempt may die before the call).
 */
async function once(deps: WebhookApplyDeps, key: string, userId: bigint | null, run: () => Promise<void>): Promise<boolean> {
  const claim = await deps.claimEffect(key);
  if (claim === "done") return false;
  if (claim === "in_flight") throw new WebhookInFlightError("effect", EFFECT_LEASE_SEC);
  try {
    await run();
  } catch (err) {
    await deps.finishEffect(key, false, userId).catch(() => undefined);
    throw err;
  }
  await deps.finishEffect(key, true, userId);
  return true;
}

function requireApi(deps: WebhookApplyDeps): BillingProvider {
  if (!deps.api) throw new Error("billing_not_configured");
  return deps.api;
}

/** Whole days of the period left, as a fraction of the period (0 when over or unknown). */
export function unusedFraction(periodStart: Date | null, periodEnd: Date | null, now: Date): number {
  if (!periodStart || !periodEnd) return 0;
  const total = periodEnd.getTime() - periodStart.getTime();
  const left = periodEnd.getTime() - now.getTime();
  if (total <= 0 || left <= DAY_MS) return 0;
  const daysLeft = Math.floor(left / DAY_MS);
  const days = Math.max(1, Math.round(total / DAY_MS));
  return Math.min(1, daysLeft / days);
}

/** The pro-rata refund of the unused days of a subscription's latest paid charge (net cents, rounded down). */
export function proRataRefundCents(order: Pick<OrderSnapshot, "netCents" | "refundableCents">, fraction: number): number {
  if (fraction <= 0) return 0;
  return Math.min(order.refundableCents, Math.floor(order.netCents * fraction));
}

const paidCharge = (o: OrderSnapshot) => (o.status === "paid" || o.status === "partially_refunded") && o.totalCents > 0;

/** Months one charge of this product / subscription pays for (null when unknown). */
function monthsOf(deps: WebhookApplyDeps, charge: OrderSnapshot, sub: SubscriptionSnapshot): number | null {
  const key = deps.productKeyOf(charge.productId);
  if (key === "monthly") return 1;
  if (key === "yearly") return 12;
  return sub.interval === "month" ? 1 : sub.interval === "year" ? 12 : null;
}

/**
 * The period a charge paid for (security review M3c): from the charge date one plan interval on, capped at the period end
 * of a subscription that is still running. Never the subscription's current period as such: a `defer` pause stretches it
 * past what the charge bought, and once the subscription is ended its period end is the end time.
 */
export function coveredPeriod(charge: Pick<OrderSnapshot, "createdAt">, months: number | null, sub: Pick<SubscriptionSnapshot, "status" | "currentPeriodEnd">): { start: Date; end: Date } | null {
  if (!months) return null;
  const start = charge.createdAt;
  let end = addMonthsUtc(start, months);
  const subEnd = sub.currentPeriodEnd;
  if (!ENDED.has(sub.status) && subEnd && subEnd.getTime() > start.getTime() && subEnd.getTime() < end.getTime()) end = subEnd;
  return { start, end };
}

/**
 * What a lifetime purchase at `at` leaves unused of a subscription (security review M2, M3, L6): the whole days left of
 * the latest PERIOD charge made up to `at` (create or cycle, paid, > 0), net cents rounded down. Decided from the charge
 * and the lifetime order's time only, so a retry after our own cancel decides the same. A trial ($0), a past-due or
 * paused period (unpaid) and a used-up month give nothing.
 */
export function unusedCharge(
  deps: WebhookApplyDeps,
  sub: SubscriptionSnapshot,
  orders: readonly OrderSnapshot[],
  at: Date,
): { charge: OrderSnapshot; cents: number } | null {
  const charge = orders
    .filter((o) => o.subscriptionId === sub.subscriptionId && paidCharge(o) && PERIOD_CHARGE_KINDS.has(o.kind) && o.createdAt.getTime() <= at.getTime())
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  if (!charge) return null;
  const period = coveredPeriod(charge, monthsOf(deps, charge, sub), sub);
  if (!period) return null;
  const fraction = unusedFraction(period.start, period.end, at);
  const cents = fraction > 0 ? Math.floor(charge.netCents * fraction) : 0;
  return cents >= 1 ? { charge, cents } : null;
}

/** A refund the audit log records when it failed (ids and the error kind only), then rethrown (500 → retry). */
async function refundOnce(
  deps: WebhookApplyDeps,
  key: string,
  userId: bigint,
  audit: { targetId: string; subscriptionId: string },
  charge: OrderSnapshot,
  cents: number,
  comment: string,
  done: (refunded: number, already: boolean) => Promise<void>,
): Promise<void> {
  await once(deps, key, userId, async () => {
    // Read fresh on this attempt: a refund already on the charge (one that landed at the provider but timed out here, or
    // support's own) means it is settled; never a second one. The amount can differ by a few cents between attempts
    // (the period cap reads a running subscription's period end, gone once we cancelled it), so it is not compared.
    if (charge.refundedCents > 0 || charge.refundableCents < 1) {
      await done(Math.min(charge.refundedCents, cents), true);
      return;
    }
    const amount = Math.min(cents, charge.refundableCents);
    try {
      await requireApi(deps).refund(charge.orderId, { amountCents: amount, reason: "other", comment }, call(deps));
    } catch (err) {
      await deps.report("billing.lifetime_upgrade_refund_failed", userId, audit.targetId, {
        subscription: audit.subscriptionId,
        order: charge.orderId,
        error: err instanceof BillingProviderError ? err.kind : "error",
      });
      throw err;
    }
    await done(amount, false);
  });
}

/**
 * Settles subscriptions of a lifetime member (DESIGN "Lifetime", security review M2/M3). Each step is its own effect
 * claim per subscription, so a step that failed is made by the retry, once, and the others are not repeated:
 *   `lifetime-cancel:<sub>`       every subscription not over yet (active, trialing, past due at any age, paused,
 *                                 pending) ends NOW at the provider: no further charge, a trial never converts;
 *   `lifetime-refund:<sub>`       the unused whole days of its paid period at the lifetime order's time (unusedCharge);
 *   `lifetime-late-refund:<ord>`  a charge of it created after the lifetime order (a dunning retry or renewal that went
 *                                 through) is refunded in full.
 * `lifetime` null (the lifetime order is unknown): the cancel only.
 */
async function settleForLifetime(
  deps: WebhookApplyDeps,
  subs: readonly SubscriptionSnapshot[],
  lifetime: { orderId: string; at: Date } | null,
  userId: bigint,
  cancelAudit: { action: string; targetId: (sub: SubscriptionSnapshot) => string },
): Promise<void> {
  const api = requireApi(deps);
  let orders: OrderSnapshot[] | null = null;
  for (const sub of subs) {
    if (!ENDED.has(sub.status)) {
      await once(deps, `lifetime-cancel:${sub.subscriptionId}`, userId, async () => {
        await api.cancelNow(sub.subscriptionId, call(deps));
        await deps.report(cancelAudit.action, userId, cancelAudit.targetId(sub), { subscription: sub.subscriptionId, cancelled: true });
      });
    }
    if (!lifetime) continue;
    orders ??= await api.listOrders(sub.customerId, { ...call(deps), limit: 20 });
    const unused = unusedCharge(deps, sub, orders, lifetime.at);
    if (unused) {
      await refundOnce(
        deps, `lifetime-refund:${sub.subscriptionId}`, userId, { targetId: lifetime.orderId, subscriptionId: sub.subscriptionId },
        unused.charge, unused.cents, "Lifetime purchase: unused days of the subscription",
        (refunded, already) =>
          deps.report("billing.lifetime_upgrade", userId, lifetime.orderId, {
            subscription: sub.subscriptionId, order: unused.charge.orderId, refundCents: refunded, ...(already ? { alreadyRefunded: true } : {}),
          }),
      );
    }
    const late = orders.filter((o) => o.subscriptionId === sub.subscriptionId && paidCharge(o) && o.createdAt.getTime() > lifetime.at.getTime());
    for (const charge of late) {
      await refundOnce(
        deps, `lifetime-late-refund:${charge.orderId}`, userId, { targetId: lifetime.orderId, subscriptionId: sub.subscriptionId },
        charge, charge.netCents, "Lifetime purchase: a charge after it",
        (refunded, already) =>
          deps.report("billing.lifetime_late_charge_refunded", userId, lifetime.orderId, {
            subscription: sub.subscriptionId, order: charge.orderId, refundCents: refunded, ...(already ? { alreadyRefunded: true } : {}),
          }),
      );
    }
  }
}

/**
 * The lifetime-upgrade rule: the member holds lifetime now, so every subscription of the same provider customer that is
 * not over, or that ended at/after the lifetime order (by us, on an earlier attempt), is settled (settleForLifetime). Read
 * from the provider (not from what the row held), so a delivery retried after a failed provider call, or a subscription
 * the row never held, is still settled.
 */
async function endSubscriptionsForLifetime(deps: WebhookApplyDeps, lifetimeOrder: OrderSnapshot, userId: bigint): Promise<void> {
  const at = lifetimeOrder.createdAt;
  const subs = (await requireApi(deps).listSubscriptions(lifetimeOrder.customerId, call(deps))).filter(
    (sub) => !ENDED.has(sub.status) || (sub.endedAt !== null && sub.endedAt.getTime() >= at.getTime()),
  );
  if (subs.length === 0) return;
  await settleForLifetime(deps, subs, { orderId: lifetimeOrder.orderId, at }, userId, {
    action: "billing.lifetime_upgrade",
    targetId: () => lifetimeOrder.orderId,
  });
}

/** M5: money that maps to no member (a returning person under a new account, a crossed customer) needs an operator. */
function alertUnmatched(deps: WebhookApplyDeps, kind: "order" | "subscription", objectId: string): void {
  deps.alert("billing.unmatched_paid_object", { kind, object: objectId });
}

async function handleOrder(order: OrderSnapshot, deps: WebhookApplyDeps): Promise<BillingOutcome> {
  const key = deps.productKeyOf(order.productId);
  if (!key) return { status: "ignored", changed: false, error: "foreign_product" };
  const audits: BillingOutcome["audits"] = [];
  let outcome: BillingOutcome;

  if (key === "lifetime") {
    const applied = await deps.applyLifetime(order, { source: "webhook", provider: deps.provider });
    outcome = outcomeFromApply(applied);
    if (applied.status === "unmatched" && paidCharge(order)) alertUnmatched(deps, "order", order.orderId);
    // Whenever this member holds the lifetime purchase (first grant or a replay/retry of it), their subscriptions end.
    if (applied.status === "applied" && (order.status === "paid" || order.status === "partially_refunded")) {
      await endSubscriptionsForLifetime(deps, order, applied.userId);
    }
  } else {
    const member = await deps.resolveUser({ customerRef: order.customerRef, customerId: order.customerId });
    if (!member) {
      if (paidCharge(order)) alertUnmatched(deps, "order", order.orderId);
      return { status: "unmatched", changed: false, customerId: order.customerId };
    }
    outcome = { status: "applied", changed: false, userId: member.id, userRef: member.referenceId };
    // A fully refunded subscription charge ends that subscription now (a refund alone does not end it at the provider).
    if (order.status === "refunded" && order.subscriptionId) {
      const subscriptionId = order.subscriptionId;
      await once(deps, `refund-revoke:${order.orderId}`, member.id, async () => {
        const api = requireApi(deps);
        await api.cancelNow(subscriptionId, call(deps));
        const fresh = await api.retrieveSubscription(subscriptionId, call(deps));
        const applied = await deps.applySnapshot(fresh, { source: "webhook", provider: deps.provider });
        outcome = { ...outcomeFromApply(applied), userId: member.id, userRef: member.referenceId };
      });
    }
  }

  if (order.status === "refunded" || order.status === "partially_refunded") {
    audits.push({ action: "billing.refund", targetType: "order", targetId: order.orderId });
  }
  const paid = (order.status === "paid" || order.status === "partially_refunded") && order.totalCents > 0;
  return {
    ...outcome,
    customerId: order.customerId,
    paidAt: paid && outcome.userId ? (order.providerTime ?? order.createdAt) : null,
    ...(audits.length ? { audits } : {}),
  };
}

export async function handleBillingEvent(event: BillingEvent, deps: WebhookApplyDeps): Promise<BillingOutcome> {
  const now = deps.now();
  switch (event.kind) {
    case "ignored":
      return { status: "ignored", changed: false, error: event.reason };

    case "subscription": {
      const snapshot = event.snapshot;
      const applied = await deps.applySnapshot(snapshot, { source: "webhook", provider: deps.provider });
      if (applied.status === "duplicate") {
        // A second entitled subscription next to the one the row holds (two checkouts paid at once): it never renews.
        const kind = snapshot.trial ? "trial" : "paid";
        if (!snapshot.cancelAtPeriodEnd) {
          await once(deps, `duplicate:${snapshot.subscriptionId}`, applied.userId, async () => {
            await requireApi(deps).scheduleCancel(snapshot.subscriptionId, { reason: null, comment: null }, call(deps));
            await deps.report(
              kind === "paid" ? "billing.duplicate_subscription_cancelled" : "billing.duplicate_trial_cancelled",
              applied.userId,
              snapshot.subscriptionId,
              kind === "paid" ? { kept: applied.kept, refund: "first_charge" } : { kept: applied.kept },
            );
          });
        }
        return { ...outcomeFromApply(applied), error: kind === "trial" ? "duplicate_trial" : "duplicate_subscription", customerId: snapshot.customerId };
      }
      if (applied.status === "superseded") {
        // Not over yet (live, past due at any age, paused, pending): it could still charge a lifetime member. Settled like
        // the lifetime upgrade (the same claims, so nothing runs twice with it), with the lifetime order's own time.
        if (!ENDED.has(snapshot.status) && storeOf(applied.lifetimeOrderId)) {
          // The lifetime purchase is the App Store's or Google Play's: it is no order of this provider, so there is no
          // order time to pro-rate from. The subscription ends as any web one a store purchase replaced
          // (stores/project.server.ts endReplacedWebSubscription, the same claim, so it happens once).
          if (!snapshot.cancelAtPeriodEnd) {
            await once(deps, `store-replaces:${snapshot.subscriptionId}`, applied.userId, async () => {
              const paidUp = snapshot.status === "active";
              if (paidUp) await requireApi(deps).scheduleCancel(snapshot.subscriptionId, { reason: null, comment: null }, call(deps));
              else await requireApi(deps).cancelNow(snapshot.subscriptionId, call(deps));
              await deps.report("billing.store_purchase_replaces_web", applied.userId, snapshot.subscriptionId, { ended: paidUp ? "period_end" : "now" });
            });
          }
        } else if (!ENDED.has(snapshot.status)) {
          const lifetime = applied.lifetimeOrderId
            ? { orderId: applied.lifetimeOrderId, at: (await requireApi(deps).retrieveOrder(applied.lifetimeOrderId, call(deps))).createdAt }
            : null;
          await settleForLifetime(deps, [snapshot], lifetime, applied.userId, {
            action: "billing.subscription_superseded_by_lifetime",
            targetId: (sub) => sub.subscriptionId,
          });
        }
        return { ...outcomeFromApply(applied), customerId: snapshot.customerId };
      }
      if (applied.status === "unmatched" && isEntitled({ subscriptionStatus: snapshot.status, cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd, currentPeriodEnd: snapshot.currentPeriodEnd }, now)) {
        alertUnmatched(deps, "subscription", snapshot.subscriptionId);
      }
      const outcome: BillingOutcome = { ...outcomeFromApply(applied), customerId: snapshot.customerId };
      if (applied.status === "applied" && applied.changed && snapshot.trial && snapshot.status === "active" && snapshot.trial.end.getTime() > now.getTime()) {
        outcome.trialEndsAt = snapshot.trial.end;
      }
      const failed = event.paymentFailed || snapshot.status === "failed";
      if (failed) {
        const member = applied.status === "applied" || applied.status === "stale"
          ? { id: applied.userId, referenceId: applied.userRef }
          : await deps.resolveUser({ customerRef: snapshot.customerRef, customerId: snapshot.customerId });
        if (member) {
          const written = await deps.recordFailure(member.id, snapshot.providerTime ?? now, event.paymentFailed ? "renewal_failed" : "subscription_failed");
          if (written === 1) return { ...outcome, userId: outcome.userId ?? member.id, userRef: outcome.userRef ?? member.referenceId, paymentFailed: true };
        }
      }
      return outcome;
    }

    case "order":
      return handleOrder(event.order, deps);

    case "refund": {
      const refund = event.refund;
      if (refund.status !== "succeeded") return { status: "ignored", changed: false, error: `refund_${refund.status}` };
      const api = requireApi(deps);
      const order = await api.retrieveOrder(refund.orderId, call(deps));
      const outcome = await handleOrder(order, deps);
      if (refund.reason === "guarantee" && outcome.userId) {
        await deps.recordMoneyBack(outcome.userId as bigint, refund.providerTime ?? refund.createdAt);
      }
      const audits = [...(outcome.audits ?? []).filter((a) => a.action !== "billing.refund"), { action: "billing.refund", targetType: "refund", targetId: refund.refundId }];
      return { ...outcome, paidAt: null, audits };
    }

    case "dispute": {
      const dispute = event.dispute;
      const audits = [{ action: "billing.dispute", targetType: "dispute", targetId: dispute.disputeId }];
      if ((dispute.status === "lost" || dispute.status === "prevented") && dispute.orderId) {
        const order = await requireApi(deps).retrieveOrder(dispute.orderId, call(deps));
        if (deps.productKeyOf(order.productId) === "lifetime") {
          const applied = await deps.applyLifetime({ ...order, status: "void", providerTime: dispute.providerTime ?? order.providerTime }, { source: "webhook", provider: deps.provider });
          return { ...outcomeFromApply(applied), customerId: order.customerId, audits };
        }
      }
      const member = await deps.resolveUser({ customerRef: null, customerId: dispute.customerId });
      return member
        ? { status: "applied", changed: false, userId: member.id, userRef: member.referenceId, customerId: dispute.customerId, audits }
        : { status: "unmatched", changed: false };
    }

    case "checkout": {
      const c = event.checkout;
      if (c.state !== "failed") return { status: "ignored", changed: false, error: `checkout_${c.state}` };
      const member = await deps.resolveUser({ customerRef: c.customerRef, customerId: c.customerId });
      if (!member) return { status: "unmatched", changed: false };
      const written = await deps.recordFailure(member.id, c.providerTime ?? now, "checkout_failed");
      return { status: "applied", changed: written === 1, userId: member.id, userRef: member.referenceId, paymentFailed: written === 1 };
    }
  }
}

/** Is `at` inside the money-back window of a first paid charge at `firstPaidAt`? */
export function insideMoneyBackWindow(firstPaidAt: Date, at: Date): boolean {
  return at.getTime() - firstPaidAt.getTime() <= MONEY_BACK_DAYS * DAY_MS;
}

/**
 * Production dependencies (Prisma, the provider, audit, Sentry), loaded lazily so the route stays importable. One set
 * per delivery: `eventId` goes into alerts, and the provider budget starts here.
 */
export async function defaultWebhookApplyDeps(api: BillingProvider | null, providerId: string, options: { eventId?: string } = {}): Promise<WebhookApplyDeps> {
  const [{ prisma }, entitlement, { JOB_PRIORITY }, { resolveCatalogPlan }] = await Promise.all([
    import("@/lib/prisma"),
    import("./entitlement"),
    import("@repo/contracts/internal/jobs"),
    import("./products"),
  ]);
  const effectKey = (key: string) => `effect:${key}`.slice(0, 100);
  return {
    provider: providerId,
    api,
    callOptions: providerBudget(),
    applySnapshot: (snapshot, options) => entitlement.applySubscriptionSnapshot(snapshot, options),
    applyLifetime: (order, options) => entitlement.applyLifetimeOrder(order, options),
    productKeyOf: (productId) => resolveCatalogPlan(productId)?.planKey ?? null,
    async resolveUser(keys) {
      if (!keys.customerRef && !keys.customerId) return null;
      const rows = await prisma.$queryRawUnsafe<MemberRef[]>(RESOLVE_BILLING_USER_SQL, keys.customerRef, keys.customerId);
      const row = rows[0];
      if (!row) return null;
      // A crossed pair (reference → one member, customer → another) belongs to neither.
      if (keys.customerId && rows.some((r) => r.referenceId !== row.referenceId && r.billingCustomerId === keys.customerId)) return null;
      // Consistency: a member found by reference whose stored customer differs is not this object's member.
      if (keys.customerId && row.billingCustomerId && row.billingCustomerId !== keys.customerId) return null;
      if (keys.customerRef && row.referenceId !== keys.customerRef) return null;
      return row;
    },
    recordFailure: (userId, at, reason) => prisma.$executeRawUnsafe(RECORD_FAILURE_SQL, userId, at.toISOString(), failureReasonOf(reason, "payment_failed")),
    async backlogPending(userId) {
      const rows = await prisma.$queryRawUnsafe<{ pending: boolean }[]>(BACKLOG_PENDING_SQL, userId, JOB_PRIORITY.BACKLOG);
      return rows[0]?.pending === true;
    },
    async claimEffect(key) {
      const { claimWebhook } = await import("@/lib/webhooks/record");
      const claim = await claimWebhook("effect", effectKey(key), key.split(":")[0] ?? "effect", null, null, { leaseSec: EFFECT_LEASE_SEC });
      return claim === "duplicate" ? "done" : claim;
    },
    async finishEffect(key, ok, userId) {
      const { finishWebhook } = await import("@/lib/webhooks/record");
      await finishWebhook("effect", effectKey(key), { status: ok ? "applied" : "error", userId, error: ok ? null : "effect_failed" });
    },
    async recordMoneyBack(userId, at) {
      const t = at.toISOString();
      await prisma.$executeRawUnsafe(`UPDATE users SET "moneyBackRefundedAt" = $2::timestamp(3) WHERE id = $1 AND "moneyBackRefundedAt" IS NULL`, userId, t);
      const { trialLedgerEmailHash } = await import("./trial-ledger");
      const rows = await prisma.$queryRawUnsafe<{ email: string }[]>(`SELECT email FROM users WHERE id = $1`, userId);
      if (rows[0]?.email) {
        await prisma.$executeRawUnsafe(
          `INSERT INTO trial_ledger ("emailHash", "moneyBackAt") VALUES ($1, $2::timestamp(3))
           ON CONFLICT ("emailHash") DO UPDATE SET "moneyBackAt" = COALESCE(trial_ledger."moneyBackAt", EXCLUDED."moneyBackAt")`,
          trialLedgerEmailHash(rows[0].email),
          t,
        );
      }
    },
    async report(action, userId, targetId, meta = {}) {
      // The audit row records an effect that already happened at the provider: a failing audit write must never turn
      // the delivery into a 500 (the provider would retry it until the endpoint is disabled). Logged instead.
      try {
        const { audit } = await import("@/lib/audit");
        await audit(null, { category: "BILLING", action, actorKind: "WEBHOOK", actorUserId: userId ?? undefined, targetType: "billing", targetId: targetId ?? undefined, meta } as never);
      } catch (err) {
        void import("@/lib/logger").then(({ logger }) => logger.warn("billing.audit_failed", { action, error: err instanceof Error ? err.name : "unknown" })).catch(() => undefined);
      }
    },
    warn(message, context) {
      void import("@/lib/logger").then(({ logger }) => logger.warn(message, context)).catch(() => undefined);
    },
    alert(message, context) {
      // logger.error with an Error sends a Sentry exception; the context (ids only) rides along as `extra`.
      const ids = { ...(options.eventId ? { event: options.eventId } : {}), ...context };
      void import("@/lib/logger").then(({ logger }) => logger.error(message, new Error(message), ids)).catch(() => undefined);
    },
    now: () => new Date(),
  };
}
