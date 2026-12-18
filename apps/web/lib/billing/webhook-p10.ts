// What Phase 10 adds to the payment webhook (phase-10 plan §7.5, after P1/P4's handling in lib/billing/dodo-events.ts
// and the route's claims sync). Runs in the route's `after()` (onProcessed), once per verified, first-seen event:
//
//   subscription.*     the billing-details cache purge (`billing:{customerId}`); a trialing subscription that landed
//                      → `scheduleTrialEnding` (WP3A's producer: TRIAL_ENDING at trialEndsAt − 48 h, idempotent by its
//                      dedupe key, so the first trialing snapshot and a trial plan switch need no extra bookkeeping)
//   payment.failed     the purge, and — only when P4 actually recorded the failure (`outcome.changed`: not older than
//                      the recorded failure nor than the last success) — `notifyPaymentFailed` (PAYMENT_FAILED, dedupe
//                      `payfail:<paymentId>`); the emit carries `cause: "payment_failed"` (lib/billing/fanout.ts)
//   payment.succeeded  the purge; for an `account-v3` member: record `lastPaymentSucceededAt` (the provider time, only
//                      forward), clear lastPaymentFailedAt/Reason when the failure is not newer than this success, and
//                      then emit `entitlement:changed {cause: "payment_succeeded"}` and the server event `payment_updated`
//                      (§10.1: the next successful payment after the member updated their card). Ordered by provider
//                      time, so a late older success never clears a newer failure and a late older failure is not
//                      recorded after a newer success (verify-2 C1).
//   refund.*, dispute.*  the purge; for an `account-v3` member: `audit_logs` (BILLING, no amounts or addresses) and a
//                      Sentry warning
//
// The producers check `account-v3` per member themselves; the clears and audits here check it the same way, so with the
// flag off nothing but the (harmless) cache purge differs from today. Never throws.
import { Prisma } from "@repo/db";
import type { Viewer } from "@/lib/auth/viewer";
import { eventTimeOf, type DodoEvent, type DodoOutcome } from "./dodo-events";

export type P10WebhookDeps = {
  db: {
    $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T>;
    $executeRaw(query: Prisma.Sql): Promise<number>;
  };
  purge(customerId: string | null): Promise<void>;
  flagOn(user: { ref: string; role: string; entitled: boolean }): Promise<boolean>;
  scheduleTrialEnding(userId: bigint, trialEndsAt: Date | null, now: Date): Promise<void>;
  notifyPaymentFailed(userId: bigint, paymentId: string, now: Date): Promise<void>;
  emitSucceeded(userId: bigint, userRef: string): Promise<void>;
  /** §10.1 `payment_updated` (S): the payment that cleared a recorded failure (the member fixed their card). */
  paymentUpdated(userRef: string): Promise<void>;
  audit(userId: bigint, action: string, targetId: string | null): Promise<void>;
  warn(message: string): void;
  now(): Date;
};

type Data = Record<string, unknown>;

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

function customerOf(data: Data): string | null {
  const c = data.customer;
  return c && typeof c === "object" ? str((c as Data).customer_id) : null;
}

/** The member a payment / refund / dispute belongs to (by customer, then subscription), one statement. */
async function resolveMember(
  deps: P10WebhookDeps,
  keys: { customerId: string | null; subscriptionId: string | null; userId?: bigint | null },
): Promise<{ id: bigint; ref: string; role: string; trialEndsAt: Date | null; subscriptionStatus: string | null; trialStartedAt: Date | null } | null> {
  if (!keys.userId && !keys.customerId && !keys.subscriptionId) return null;
  const rows = await deps.db.$queryRaw<
    { id: bigint; ref: string; role: string; trialEndsAt: Date | null; subscriptionStatus: string | null; trialStartedAt: Date | null }[]
  >(Prisma.sql`SELECT id, "referenceId" AS ref, role::text AS role, "trialEndsAt", "subscriptionStatus", "trialStartedAt" FROM users
    WHERE id = ${keys.userId ?? null} OR "dodoCustomerId" = ${keys.customerId} OR "subscriptionId" = ${keys.subscriptionId}
    ORDER BY (id = ${keys.userId ?? null}) IS TRUE DESC, ("dodoCustomerId" = ${keys.customerId}) IS TRUE DESC, id LIMIT 1`);
  return rows[0] ?? null;
}

/**
 * One statement: `lastPaymentSucceededAt` moves forward to the success's provider time `at`, and the recorded failure
 * is cleared only when it is not newer than `at` (an older success delivered late leaves a newer failure). `cleared`:
 * a failure was cleared by this success.
 */
export function paymentSucceededSql(userId: bigint, at: Date): Prisma.Sql {
  const t = at.toISOString();
  return Prisma.sql`WITH old AS (SELECT "lastPaymentFailedAt" AS f FROM users WHERE id = ${userId} FOR UPDATE)
UPDATE users u SET
  "lastPaymentSucceededAt" = GREATEST(COALESCE(u."lastPaymentSucceededAt", ${t}::timestamp(3)), ${t}::timestamp(3)),
  "lastPaymentFailedAt" = CASE WHEN u."lastPaymentFailedAt" <= ${t}::timestamp(3) THEN NULL ELSE u."lastPaymentFailedAt" END,
  "lastPaymentFailureReason" = CASE WHEN u."lastPaymentFailedAt" <= ${t}::timestamp(3) THEN NULL ELSE u."lastPaymentFailureReason" END
 FROM old WHERE u.id = ${userId}
RETURNING (old.f IS NOT NULL AND old.f <= ${t}::timestamp(3)) AS cleared`;
}

export async function onP10WebhookEffects(event: DodoEvent, outcome: DodoOutcome, deps?: P10WebhookDeps): Promise<void> {
  try {
    const d = deps ?? (await defaultP10WebhookDeps());
    const data = (event.data && typeof event.data === "object" ? event.data : {}) as Data;
    const customerId = customerOf(data);
    const type = event.type;
    if (!type.startsWith("subscription.") && !type.startsWith("payment.") && !type.startsWith("refund.") && !type.startsWith("dispute.")) return;
    await d.purge(customerId);
    const now = d.now();

    if (type.startsWith("subscription.")) {
      const trialDays = typeof data.trial_period_days === "number" ? data.trial_period_days : 0;
      if (outcome.status === "applied" && outcome.changed && outcome.userId && trialDays > 0 && data.status === "active") {
        const member = await resolveMember(d, { userId: outcome.userId as bigint, customerId, subscriptionId: str(data.subscription_id) });
        if (member?.trialEndsAt && member.trialEndsAt.getTime() > now.getTime()) await d.scheduleTrialEnding(member.id, member.trialEndsAt, now);
      }
      return;
    }

    if (type === "payment.failed") {
      const paymentId = str(data.payment_id);
      // A stale failure (older than the recorded one or than the last success) changed nothing: no notification.
      if (outcome.status === "applied" && outcome.changed && outcome.userId && paymentId) await d.notifyPaymentFailed(outcome.userId as bigint, paymentId, now);
      // P12 (phase-12 plan §10.3, D-H): the admin feed's "Payment failed for {username} · retrying" (BILLING, no amounts).
      if (outcome.status === "applied" && outcome.changed && outcome.userId) await d.audit(outcome.userId as bigint, "billing.payment_failed", paymentId);
      return;
    }

    const member = await resolveMember(d, { userId: (outcome.userId as bigint | undefined) ?? null, customerId, subscriptionId: str(data.subscription_id) });
    if (!member) return;
    const on = await d.flagOn({ ref: member.ref, role: member.role, entitled: true });
    if (!on) return;
    if (type === "payment.succeeded") {
      const rows = await d.db.$queryRaw<{ cleared: boolean }[]>(paymentSucceededSql(member.id, eventTimeOf(event) ?? now));
      if (rows[0]?.cleared) {
        await d.emitSucceeded(member.id, member.ref);
        await d.paymentUpdated(member.ref);
      }
      return;
    }
    // refund.* / dispute.*: the record and an operator heads-up (no amounts, no addresses).
    await d.audit(member.id, type.startsWith("refund.") ? "billing.refund" : "billing.dispute", str(data.payment_id) ?? str(data.refund_id) ?? str(data.dispute_id));
    d.warn(type.startsWith("refund.") ? "billing.refund_received" : "billing.dispute_received");
  } catch {
    // The webhook is already answered; these are best-effort side effects (the reconcile task heals billing state).
  }
}

/** The route's dependencies (exported for the int test of their wiring). */
export async function defaultP10WebhookDeps(): Promise<P10WebhookDeps> {
  const [{ prisma }, { purgeBillingDetails }, producers, { accountV3For }] = await Promise.all([
    import("@/lib/prisma"),
    import("./billing-details"),
    import("@/lib/notify/producers.server"),
    import("@/lib/services/profile"),
  ]);
  const db = prisma as unknown as P10WebhookDeps["db"];
  return {
    db,
    purge: (customerId) => purgeBillingDetails(customerId),
    flagOn: (user) =>
      accountV3For({ ref: user.ref, role: user.role === "ADMIN" ? "admin" : "user", user: { ref: user.ref, role: user.role }, entitlement: { member: user.entitled } } as unknown as Viewer),
    async scheduleTrialEnding(userId, trialEndsAt, now) {
      await producers.scheduleTrialEnding(prisma as never, { userId, trialEndsAt, now });
    },
    async notifyPaymentFailed(userId, paymentId, now) {
      await producers.notifyPaymentFailed(prisma as never, { userId, paymentId, now });
    },
    async emitSucceeded(userId, userRef) {
      const { onPaymentEffects } = await import("./fanout");
      await onPaymentEffects({ userId, userRef, paymentFailed: false, releaseBacklog: false, paymentSucceeded: true, withCause: true });
    },
    async paymentUpdated(userRef) {
      const { captureMembershipEvent } = await import("./membership-events.server");
      await captureMembershipEvent("payment_updated", {}, userRef);
    },
    async audit(userId, action, targetId) {
      const { audit } = await import("@/lib/audit");
      await audit(null, { category: "BILLING", action, actorKind: "WEBHOOK", actorUserId: userId, targetType: "payment", targetId: targetId ?? undefined, meta: {} } as never);
    },
    warn(message) {
      void import("@sentry/nextjs")
        .then((Sentry) => {
          const mod = Sentry as unknown as { captureMessage?: (m: string, c: unknown) => unknown; default?: { captureMessage?: (m: string, c: unknown) => unknown } };
          (mod.captureMessage ?? mod.default?.captureMessage)?.(message, { level: "warning", tags: { area: "billing" } });
        })
        .catch(() => undefined);
    },
    now: () => new Date(),
  };
}
