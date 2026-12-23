// The billing webhook pipeline (provider-neutral): one verified, first-seen delivery, already mapped by the adapter to a
// BillingEvent, becomes row writes and provider calls. The route (app/api/webhook/billing/route.ts) verifies, claims the
// delivery id and runs `handleBillingEvent` inside processWebhook; the outcome lands on webhook_events and drives the
// after() side effects (Clerk claims, emits, P10 producers).
//
//   subscription   the compare-and-set apply (entitlement.ts). A duplicate entitled subscription is cancelled at its
//                  period end (trial: never charged) and audited; one that would sit beside a lifetime purchase is
//                  cancelled now. `paymentFailed` (renewal failed) or a never-started subscription records the failure.
//   order          a lifetime order grants/revokes lifetime (applyLifetimeOrder); a lifetime that replaced a live
//                  subscription ends it now and refunds its unused days (exactly once per lifetime order). A paid charge
//                  (> 0) clears a payment failure (P10) and releases the import backlog. A FULLY refunded subscription
//                  order ends that subscription now and applies the provider's fresh state (access ends).
//   refund         succeeded → the order is re-read from the provider and handled as above (covers a missed
//                  order.refunded); a `guarantee` refund records the one money-back per person; audit.
//   dispute        lost / prevented on a lifetime order → revoked; audit (the provider ends subscriptions itself).
//   checkout       failed → the failure is recorded (an open activation page answers `failed`).
//
// Every provider call that changes money or access runs at most once per object: an effect claim (`effect:<name>:<id>`)
// in webhook_events is taken first, finished `applied` after the call, `error` on a failure (so the provider's retry of
// the delivery re-admits it). Provider failures throw (the route answers 500 and the provider retries the delivery).
import type { WebhookOutcome } from "@/lib/webhooks/record";
import type { ApplyOutcome, LifetimeOutcome } from "./entitlement";
import { isEntitled } from "./entitlement-rules";
import { MONEY_BACK_DAYS } from "./copy";
import type { BillingEvent, BillingProvider, OrderSnapshot, SubscriptionSnapshot } from "./providers/types";

const DAY_MS = 86_400_000;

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
  /** Takes the effect claim `effect:<key>`: true when this caller must run the effect. */
  claimEffect(key: string): Promise<boolean>;
  finishEffect(key: string, ok: boolean, userId: bigint | null): Promise<void>;
  /** users.moneyBackRefundedAt + trial_ledger.moneyBackAt (only forward-filled, once). */
  recordMoneyBack(userId: bigint, at: Date): Promise<void>;
  report(action: string, userId: bigint | null, targetId: string | null, meta?: Record<string, string | number | boolean>): Promise<void>;
  warn(message: string, context: Record<string, string>): void;
  now(): Date;
}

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
  }
}

/** Runs a money/access-changing provider call at most once for `key`. */
async function once(deps: WebhookApplyDeps, key: string, userId: bigint | null, run: () => Promise<void>): Promise<boolean> {
  if (!(await deps.claimEffect(key))) return false;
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

/**
 * The lifetime-upgrade rule (DESIGN "Lifetime"): the member holds lifetime now, so every subscription of the same
 * provider customer that still bills ends NOW (no further charge; a trial never converts) and the unused whole days of
 * its latest paid charge are refunded. Read from the provider (not from what the row held), so a delivery retried after
 * a failed provider call, or a subscription the row never held, is still ended. Exactly once per lifetime order (the
 * effect claim); a failure releases the claim so the provider's retry of the delivery runs it again.
 */
async function endSubscriptionsForLifetime(deps: WebhookApplyDeps, lifetimeOrder: OrderSnapshot, userId: bigint): Promise<void> {
  await once(deps, `lifetime-upgrade:${lifetimeOrder.orderId}`, userId, async () => {
    const api = requireApi(deps);
    const now = deps.now();
    const subs = await api.listSubscriptions(lifetimeOrder.customerId);
    let ended = 0;
    let refunded = 0;
    for (const sub of subs) {
      const live = isEntitled({ subscriptionStatus: sub.status, cancelAtPeriodEnd: sub.cancelAtPeriodEnd, currentPeriodEnd: sub.currentPeriodEnd }, now);
      if (!live && sub.status !== "pending") continue;
      const inTrial = !!sub.trial && sub.trial.end.getTime() > now.getTime();
      await api.cancelNow(sub.subscriptionId);
      ended += 1;
      if (!live || inTrial || sub.status !== "active") continue;
      const orders = await api.listOrders(sub.customerId, { limit: 20 });
      const latest = orders
        .filter((o) => o.subscriptionId === sub.subscriptionId && (o.status === "paid" || o.status === "partially_refunded") && o.totalCents > 0)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      if (!latest) continue;
      const cents = proRataRefundCents(latest, unusedFraction(sub.currentPeriodStart, sub.currentPeriodEnd, now));
      if (cents >= 1) {
        await api.refund(latest.orderId, { amountCents: cents, reason: "other", comment: "Lifetime purchase: unused days of the subscription" });
        refunded += cents;
      }
    }
    if (ended > 0) await deps.report("billing.lifetime_upgrade", userId, lifetimeOrder.orderId, { cancelled: ended, refundCents: refunded });
  });
}

async function handleOrder(order: OrderSnapshot, deps: WebhookApplyDeps): Promise<BillingOutcome> {
  const key = deps.productKeyOf(order.productId);
  if (!key) return { status: "ignored", changed: false, error: "foreign_product" };
  const audits: BillingOutcome["audits"] = [];
  let outcome: BillingOutcome;

  if (key === "lifetime") {
    const applied = await deps.applyLifetime(order, { source: "webhook", provider: deps.provider });
    outcome = outcomeFromApply(applied);
    // Whenever this member holds the lifetime purchase (first grant or a replay/retry of it), their subscriptions end.
    if (applied.status === "applied" && (order.status === "paid" || order.status === "partially_refunded")) {
      await endSubscriptionsForLifetime(deps, order, applied.userId);
    }
  } else {
    const member = await deps.resolveUser({ customerRef: order.customerRef, customerId: order.customerId });
    if (!member) return { status: "unmatched", changed: false, customerId: order.customerId };
    outcome = { status: "applied", changed: false, userId: member.id, userRef: member.referenceId };
    // A fully refunded subscription charge ends that subscription now (a refund alone does not end it at the provider).
    if (order.status === "refunded" && order.subscriptionId) {
      const subscriptionId = order.subscriptionId;
      await once(deps, `refund-revoke:${order.orderId}`, member.id, async () => {
        const api = requireApi(deps);
        await api.cancelNow(subscriptionId);
        const fresh = await api.retrieveSubscription(subscriptionId);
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
            await requireApi(deps).scheduleCancel(snapshot.subscriptionId, { reason: null, comment: null });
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
        if (applied.live) {
          await once(deps, `superseded:${snapshot.subscriptionId}`, applied.userId, async () => {
            await requireApi(deps).cancelNow(snapshot.subscriptionId);
            await deps.report("billing.subscription_superseded_by_lifetime", applied.userId, snapshot.subscriptionId);
          });
        }
        return { ...outcomeFromApply(applied), customerId: snapshot.customerId };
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
      const order = await api.retrieveOrder(refund.orderId);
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
        const order = await requireApi(deps).retrieveOrder(dispute.orderId);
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

/** Production dependencies (Prisma, the provider, audit, Sentry), loaded lazily so the route stays importable. */
export async function defaultWebhookApplyDeps(api: BillingProvider | null, providerId: string): Promise<WebhookApplyDeps> {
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
      const { recordWebhook } = await import("@/lib/webhooks/record");
      return recordWebhook("effect", effectKey(key), key.split(":")[0] ?? "effect", null, null);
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
    now: () => new Date(),
  };
}
