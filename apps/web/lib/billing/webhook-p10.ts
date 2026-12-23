// What Phase 10 (and P12's admin feed) add to the billing webhook, run in the route's `after()` once per verified,
// first-seen delivery, from the pipeline's provider-neutral outcome (lib/billing/webhook-apply.ts):
//
//   any event with a customer   the billing-details cache purge (`billing:{customerId}`)
//   trialEndsAt                 a trialing subscription landed → `scheduleTrialEnding` (TRIAL_ENDING at trialEndsAt − 48 h,
//                               idempotent by its dedupe key)
//   paymentFailed               `notifyPaymentFailed` (PAYMENT_FAILED, dedupe `payfail:<delivery id>`) + the admin feed's
//                               `billing.payment_failed` audit row
//   paidAt                      for an `account-v3` member: `lastPaymentSucceededAt` moves forward to the charge's provider
//                               time and a failure not newer than it is cleared; then `entitlement:changed {cause:
//                               "payment_succeeded"}` and the `payment_updated` server event. Ordered by provider time, so a
//                               late older success never clears a newer failure (verify-2 C1).
//   audits                      refund / dispute rows (ids only) + an operator heads-up in Sentry
//
// The producers check `account-v3` per member themselves. Never throws.
import { Prisma } from "@repo/db";
import type { Viewer } from "@/lib/auth/viewer";
import type { BillingOutcome } from "./webhook-apply";

export type P10WebhookDeps = {
  db: {
    $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T>;
    $executeRaw(query: Prisma.Sql): Promise<number>;
  };
  purge(customerId: string | null): Promise<void>;
  flagOn(user: { ref: string; role: string; entitled: boolean }): Promise<boolean>;
  scheduleTrialEnding(userId: bigint, trialEndsAt: Date | null, now: Date): Promise<void>;
  notifyPaymentFailed(userId: bigint, paymentKey: string, now: Date): Promise<void>;
  emitSucceeded(userId: bigint, userRef: string): Promise<void>;
  /** §10.1 `payment_updated` (S): the payment that cleared a recorded failure (the member fixed their card). */
  paymentUpdated(userRef: string): Promise<void>;
  audit(userId: bigint | null, action: string, targetType: string, targetId: string | null): Promise<void>;
  warn(message: string): void;
  now(): Date;
};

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

export async function onP10WebhookEffects(outcome: BillingOutcome, deliveryId: string, deps?: P10WebhookDeps): Promise<void> {
  try {
    const d = deps ?? (await defaultP10WebhookDeps());
    const now = d.now();
    if (outcome.customerId) await d.purge(outcome.customerId);
    const userId = (outcome.userId as bigint | null | undefined) ?? null;
    if (userId && outcome.trialEndsAt && outcome.trialEndsAt.getTime() > now.getTime()) await d.scheduleTrialEnding(userId, outcome.trialEndsAt, now);
    if (userId && outcome.paymentFailed) {
      await d.notifyPaymentFailed(userId, deliveryId, now);
      await d.audit(userId, "billing.payment_failed", "billing", null);
    }
    for (const a of outcome.audits ?? []) {
      await d.audit(userId, a.action, a.targetType, a.targetId);
      if (a.action === "billing.refund" || a.action === "billing.dispute") d.warn(a.action === "billing.refund" ? "billing.refund_received" : "billing.dispute_received");
    }
    if (userId && outcome.paidAt && outcome.userRef) {
      const rows = await d.db.$queryRaw<{ id: bigint; ref: string; role: string }[]>(
        Prisma.sql`SELECT id, "referenceId" AS ref, role::text AS role FROM users WHERE id = ${userId}`,
      );
      const member = rows[0];
      if (!member || !(await d.flagOn({ ref: member.ref, role: member.role, entitled: true }))) return;
      const cleared = await d.db.$queryRaw<{ cleared: boolean }[]>(paymentSucceededSql(member.id, outcome.paidAt));
      if (cleared[0]?.cleared) {
        await d.emitSucceeded(member.id, member.ref);
        await d.paymentUpdated(member.ref);
      }
    }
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
    async notifyPaymentFailed(userId, paymentKey, now) {
      await producers.notifyPaymentFailed(prisma as never, { userId, paymentId: paymentKey, now });
    },
    async emitSucceeded(userId, userRef) {
      const { onPaymentEffects } = await import("./fanout");
      await onPaymentEffects({ userId, userRef, paymentFailed: false, releaseBacklog: false, paymentSucceeded: true, withCause: true });
    },
    async paymentUpdated(userRef) {
      const { captureMembershipEvent } = await import("./membership-events.server");
      await captureMembershipEvent("payment_updated", {}, userRef);
    },
    async audit(userId, action, targetType, targetId) {
      const { audit } = await import("@/lib/audit");
      await audit(null, { category: "BILLING", action, actorKind: "WEBHOOK", actorUserId: userId ?? undefined, targetType, targetId: targetId ?? undefined, meta: {} } as never);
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
