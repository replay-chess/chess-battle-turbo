// Writes a member's users row (the one membership every reader uses) from their store purchases (./decide.ts decides,
// lib/billing/entitlement-rules.ts gives the fields), and carries out what follows from it.
//
// projectUser is safe to run at any time and any number of times: it locks the member's row, reads their purchases and
// writes only when something differs. The web provider's writers use an optimistic compare-and-set on
// `subscriptionSourceAt`, so every write here moves that column: a web write that read the row before us loses and reads
// it again.
import "server-only";
import { LIFETIME_INTERVAL, fieldsFromSnapshot, isEntitled, p10FieldsFromSnapshot, type EntitlementSummary } from "../entitlement-rules";
import {
  applyCause,
  changesAnything,
  clearPauseJobsSql,
  scheduleFanout,
  SNAPSHOT_USER_SELECT,
  summarizeUserEntitlement,
  type AppliedChange,
  type ApplySource,
  type SnapshotWrite,
} from "../entitlement";
import { BILLING_PROVIDER_INFO } from "../providers/info";
import { BillingProviderError } from "../providers/types";
import { getProductCatalog } from "../products";
import { earlyTrialEndFromSnapshot, trialFieldsFromSnapshot } from "../trial-rules";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { decideHolder, snapshotOfPurchase, type MemberPurchase } from "./decide";
import { isStoreId, storeOf, storeSubscriptionId } from "./ids";

export type Projection = {
  userId: bigint;
  userRef: string;
  entitlement: EntitlementSummary;
  /** store_purchases.id the row shows, or null while a web membership (or nothing) holds it. */
  holds: string | null;
  /** The row was written: the fan-out (live update, imports, ledger, lapse date) and the Clerk claims must follow. */
  change: AppliedChange | null;
  /** The web subscription this projection displaced; it still charges until ended (endReplacedWebSubscription). */
  replacesWeb: string | null;
  /** Live purchases of the member that are not the one shown: they pay twice. */
  beside: MemberPurchase[];
};

/** The effect claim (webhook_events, provider "effect") of ending one displaced web subscription; also in webhook-apply. */
export const REPLACED_WEB_EFFECT = "store-replaces";
const effectId = (name: string, id: string) => `effect:${name}:${id}`.slice(0, 100);

export async function projectUser(userId: bigint, o: { now: Date; source: ApplySource }): Promise<Projection | null> {
  const { now, source } = o;
  const done = await prisma.$transaction(
    async (tx) => {
      await tx.$queryRawUnsafe(`SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE`, userId);
      const user = await tx.user.findUnique({ where: { id: userId }, select: SNAPSHOT_USER_SELECT });
      if (!user) return null;
      const purchases = await tx.storePurchase.findMany({ where: { userId } });
      const decision = decideHolder(user, purchases, now);
      const before = summarizeUserEntitlement(user, now);
      const unchanged = {
        userId,
        userRef: user.referenceId,
        entitlement: before,
        change: null,
        replacesWeb: null,
        beside: decision.kind === "release" ? [] : decision.beside,
        clearPause: false,
      };
      if (decision.kind === "keep") return { ...unchanged, holds: null };

      let data: SnapshotWrite;
      let holds: string | null = null;
      let at: Date;
      if (decision.kind === "hold") {
        const p = decision.purchase;
        const snapshot = snapshotOfPurchase(p);
        const takesOver = storeOf(user.subscriptionId) === null;
        holds = p.id;
        at = p.sourceAt;
        const ended = p.currentPeriodEnd && p.currentPeriodEnd.getTime() <= now.getTime() ? p.currentPeriodEnd : now;
        if (!isEntitled({ subscriptionStatus: p.status, currentPeriodEnd: p.currentPeriodEnd, cancelAtPeriodEnd: p.cancelAtPeriodEnd }, now)) at = ended;
        data = {
          ...fieldsFromSnapshot(snapshot, getProductCatalog()),
          ...(p.planKey === "lifetime" ? { planInterval: LIFETIME_INTERVAL } : {}),
          ...p10FieldsFromSnapshot(snapshot, getProductCatalog(), user),
          // The free trial is recorded once, whoever billed it; a paid purchase inside a trial's window ends it there.
          ...(trialFieldsFromSnapshot(user, snapshot) ??
            earlyTrialEndFromSnapshot(p.trialStartedAt ? user : { ...user, subscriptionId: snapshot.subscriptionId }, snapshot) ??
            {}),
          providerSubscriptionStatus: snapshot.providerStatus,
          // A customer of a retired web provider keeps its label: account deletion must not send it to the current one.
          ...(!user.billingProvider || isStoreId(user.billingProvider) || user.billingProvider === BILLING_PROVIDER_INFO.id ? { billingProvider: p.store } : {}),
          // A pause belongs to the web subscription it was asked for.
          ...(takesOver ? { pausedFrom: null, pausedUntil: null } : {}),
        };
      } else {
        // The buyer moved the purchase to another account. The id keeps saying "had a store membership" without being
        // the purchase's (users."subscriptionId" is unique and the new owner's row needs it).
        const store = storeOf(user.subscriptionId)!;
        at = now;
        data = {
          plan: null,
          planInterval: user.planInterval,
          subscriptionId: storeSubscriptionId(store, `moved:${userId}`),
          subscriptionStatus: "expired",
          subscriptionProductId: user.subscriptionProductId,
          currentPeriodEnd: user.currentPeriodEnd && user.currentPeriodEnd.getTime() <= now.getTime() ? user.currentPeriodEnd : now,
          cancelAtPeriodEnd: false,
          scheduledPlanKey: null,
          scheduledChangeAt: null,
          pausedAt: null,
          providerSubscriptionStatus: "moved",
        };
      }
      if (!changesAnything(user, data)) return { ...unchanged, holds };

      const stored = user.subscriptionSourceAt?.getTime() ?? 0;
      const written = { ...data, subscriptionSourceAt: new Date(Math.max(at.getTime(), stored + 1)), subscriptionUpdatedAt: now };
      await tx.user.update({ where: { id: userId }, data: written, select: { id: true } });
      const replacesWeb = decision.kind === "hold" ? decision.replacesWeb : null;
      if (replacesWeb) {
        // Written with the row, so a crash before the call leaves work the daily task finds (status "error" = to do).
        await tx.webhookEvent.createMany({
          data: [{ provider: "effect", eventId: effectId(REPLACED_WEB_EFFECT, replacesWeb), type: REPLACED_WEB_EFFECT, userId, status: "error", error: "pending" }],
          skipDuplicates: true,
        });
      }
      const after = summarizeUserEntitlement({ ...user, ...written }, now);
      const change: AppliedChange = { userId, userRef: user.referenceId, before, after, eventTime: at, source, cause: applyCause(user, data, before, after) };
      return { ...unchanged, holds, entitlement: after, change, replacesWeb, clearPause: decision.kind === "hold" && !!(user.pausedFrom || user.pausedUntil) };
    },
    { maxWait: 5_000, timeout: 10_000 },
  );
  if (!done) return null;
  const { clearPause, ...projection } = done;
  if (clearPause) await clearPauseJobsSql(userId).catch(() => undefined);
  if (projection.change) logger.info("[billing] store purchase projected", { user: String(userId), source, status: projection.entitlement.status ?? "none" });
  return projection;
}

/** What follows a projection, after the response. Each step is safe to repeat and none can undo the write. */
export function followUp(p: Projection, o: { now: Date; after: (task: () => unknown) => void; syncClaims: (userId: bigint) => Promise<unknown> }): void {
  if (p.change) {
    scheduleFanout(p.change);
    o.after(() => o.syncClaims(p.userId));
  }
  if (p.replacesWeb) {
    const sub = p.replacesWeb;
    o.after(() => endReplacedWebSubscription(p.userId, sub));
  }
  if (p.beside.length > 0) o.after(() => noteBeside(p));
}

/** True once per key (the marker is a finished effect row). */
export async function firstTime(name: string, id: string, userId: bigint): Promise<boolean> {
  const { count } = await prisma.webhookEvent.createMany({
    data: [{ provider: "effect", eventId: effectId(name, id), type: name, userId, status: "applied", processedAt: new Date() }],
    skipDuplicates: true,
  });
  return count === 1;
}

/** A member who pays twice (web and store, or two stores): one audit row and one warning per purchase. */
async function noteBeside(p: Projection): Promise<void> {
  for (const purchase of p.beside) {
    if (!(await firstTime("store-beside", purchase.id, p.userId))) continue;
    logger.warn("[billing] store purchase beside another membership", { user: String(p.userId), store: purchase.store });
    await auditBilling("billing.store_purchase_beside", p.userId, purchase.id, { store: purchase.store, plan: purchase.planKey, beside: p.holds ? "store" : "web" });
  }
}

/** One BILLING audit row (ids only); a failing audit never fails the work it records. */
export async function auditBilling(action: string, userId: bigint | null, targetId: string, meta: Record<string, string | number | boolean>, actorKind: "WEBHOOK" | "SYSTEM" | "USER" = "SYSTEM"): Promise<void> {
  try {
    const { audit } = await import("@/lib/audit");
    await audit(null, { category: "BILLING", action, actorKind, actorUserId: userId, targetType: "store_purchase", targetId: targetId.slice(0, 64), meta });
  } catch (err) {
    logger.warn("billing.audit_failed", { action, error: err instanceof Error ? err.name : "unknown" });
  }
}

/**
 * Ends the web subscription a store purchase took the row from, once: at its period end when it is paid up, at once when
 * it is not (past due, paused: its next charge would be the first one the member notices). No refund: support decides.
 * Returns false when it must be tried again (the daily task does).
 */
export async function endReplacedWebSubscription(userId: bigint, subscriptionId: string): Promise<boolean> {
  const { claimWebhook, finishWebhook } = await import("@/lib/webhooks/record");
  const id = effectId(REPLACED_WEB_EFFECT, subscriptionId);
  const claim = await claimWebhook("effect", id, REPLACED_WEB_EFFECT, null, null, { leaseSec: 30 });
  if (claim !== "claimed") return claim === "duplicate";
  let mode = "already_ended";
  try {
    const { meteredBillingProvider } = await import("../membership-actions.server");
    const api = meteredBillingProvider();
    if (!api) throw new Error("billing_not_configured");
    let sub: Awaited<ReturnType<typeof api.retrieveSubscription>> | null = null;
    try {
      sub = await api.retrieveSubscription(subscriptionId);
    } catch (err) {
      if (!(err instanceof BillingProviderError && err.kind === "not_found")) throw err;
    }
    if (sub?.status === "active") {
      if (!sub.cancelAtPeriodEnd) {
        await api.scheduleCancel(subscriptionId, { reason: null, comment: null });
        mode = "period_end";
      }
    } else if (sub && !["cancelled", "expired", "failed"].includes(sub.status)) {
      await api.cancelNow(subscriptionId);
      mode = "now";
    }
  } catch (err) {
    await finishWebhook("effect", id, { status: "error", userId, error: "effect_failed" }).catch(() => undefined);
    logger.warn("[billing] the web subscription a store purchase replaced is not ended yet", { user: String(userId), error: err instanceof Error ? err.name : "unknown" });
    return false;
  }
  await finishWebhook("effect", id, { status: "applied", userId, error: null });
  await auditBilling("billing.store_purchase_replaces_web", userId, subscriptionId, { ended: mode });
  return true;
}
