// The daily look at every store purchase that may still change (cron task `store-purchases`), and the refresh of one
// member. Notifications can be lost, so nothing here is the only way a change arrives, and everything is: it asks the
// store, records the answer like a notification, acknowledges what Google still waits for, ends what a store purchase
// replaced on the web, and expires what nobody has renewed.
import "server-only";
import type { StorePurchase } from "@repo/db";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { BillingProviderError } from "../providers/types";
import type { ApplySource } from "../entitlement";
import { appleFacts } from "./apple/map";
import { storePurchasesOn, type StoreEnv } from "./config";
import type { StoreFacts } from "./facts";
import { acknowledge, appStore, googlePlay, readPlay, recordPlay } from "./iap.server";
import { endReplacedWebSubscription, followUp, REPLACED_WEB_EFFECT, type Projection } from "./project.server";
import { adoptPurchases, openPurchaseToken, projectOwners, recordPurchase, type Claimant, type Recorded } from "./purchases.server";

export const STORE_RECONCILE_LIMIT = 50;
/** Without an answer from the store, a period that ended this long ago was not renewed. */
export const UNCONFIRMED_EXPIRY_MS = 72 * 3_600_000;

/** Purchases of a member that are not over, asked about least recently; those past their end or unacknowledged first. */
export const STORE_CANDIDATES_SQL = `SELECT id FROM store_purchases
WHERE "userId" IS NOT NULL AND status IN ('active', 'past_due', 'on_hold', 'paused')
  AND ("checkedAt" < ($1::timestamptz AT TIME ZONE 'UTC') - interval '20 hours'
       OR "currentPeriodEnd" < ($1::timestamptz AT TIME ZONE 'UTC')
       OR (store = 'google_play' AND "acknowledgedAt" IS NULL))
ORDER BY (store = 'google_play' AND "acknowledgedAt" IS NULL) DESC, "checkedAt" LIMIT $2`;

/** Asks the store about one purchase and records the answer. null: nothing could be asked (no API, no token). */
async function reread(purchase: StorePurchase, env: StoreEnv, now: Date): Promise<Recorded | null> {
  if (purchase.store === "app_store") {
    const store = appStore(env);
    if (!store?.api) return null;
    const environment = purchase.environment === "production" ? "production" : "sandbox";
    const read = purchase.planKey === "lifetime" ? await store.api.transaction(purchase.latestTransactionId ?? purchase.purchaseKey, environment) : await store.api.subscription(purchase.purchaseKey, environment);
    return recordPurchase({ facts: appleFacts(store.config, read.tx, now, read), now });
  }
  const play = googlePlay(env);
  const token = play && openPurchaseToken(purchase);
  if (!play || !token) return null;
  const read = await readPlay(play, purchase.planKey === "lifetime" ? "lifetime" : "subscription", purchase.productId, token);
  if (!read.facts) return null;
  const recorded = await recordPlay(read, read.facts, token, { now });
  if (recorded) await acknowledge(play, recorded, read, token);
  return recorded;
}

/** The record of a subscription whose period ended long ago with no word from its store. */
function unrenewed(p: StorePurchase, now: Date): StoreFacts {
  return {
    store: p.store as StoreFacts["store"],
    purchaseKey: p.purchaseKey,
    productId: p.productId,
    planKey: p.planKey as StoreFacts["planKey"],
    environment: p.environment as StoreFacts["environment"],
    accountToken: p.accountToken,
    status: "expired",
    rawStatus: "unconfirmed",
    purchasedAt: p.purchasedAt,
    periodStartAt: p.periodStartAt,
    currentPeriodEnd: p.currentPeriodEnd,
    cancelAtPeriodEnd: false,
    scheduled: null,
    transactionId: p.latestTransactionId,
    // Just after what the store last said, so its next statement about a renewal still counts as newer.
    sourceAt: new Date(Math.min(now.getTime(), p.sourceAt.getTime() + 1)),
    complete: true,
  };
}

/** Brings one purchase up to date. `asked` says whether its store answered. */
export async function refreshPurchase(purchase: StorePurchase, o: { env: StoreEnv; now: Date; source: ApplySource }): Promise<{ asked: boolean; projections: Projection[] }> {
  let recorded: Recorded | null = null;
  let asked = true;
  try {
    recorded = await reread(purchase, o.env, o.now);
    asked = recorded !== null;
  } catch (err) {
    if (!(err instanceof BillingProviderError) || err.kind !== "not_found") throw err;
    asked = false;
  }
  const end = purchase.currentPeriodEnd;
  if (!recorded && end && o.now.getTime() - end.getTime() > UNCONFIRMED_EXPIRY_MS) {
    recorded = await recordPurchase({ facts: unrenewed(purchase, o.now), now: o.now });
  }
  if (!recorded) {
    await prisma.storePurchase.update({ where: { id: purchase.id }, data: { checkedAt: o.now }, select: { id: true } });
    return { asked, projections: [] };
  }
  return { asked, projections: await projectOwners(recorded, o) };
}

/**
 * `POST /api/billing/refresh` of a member: claims what names them, asks the store about the purchase their row shows and
 * writes the row. Returns false when a store that could be asked did not answer.
 */
export async function refreshMember(who: Claimant, o: { env: StoreEnv; now: Date; after: (task: () => unknown) => void; syncClaims: (userId: bigint) => Promise<unknown> }): Promise<{ refreshed: boolean; changed: boolean }> {
  if (!storePurchasesOn(o.env)) return { refreshed: false, changed: false };
  const run = { env: o.env, now: o.now, source: "api" as const };
  const adopted = await adoptPurchases(who, run);
  if (!adopted) return { refreshed: false, changed: false };
  followUp(adopted, o);
  let changed = adopted.change !== null;
  if (!adopted.holds) return { refreshed: true, changed };
  const shown = await prisma.storePurchase.findUnique({ where: { id: adopted.holds } });
  if (!shown) return { refreshed: true, changed };
  try {
    const { projections } = await refreshPurchase(shown, run);
    for (const p of projections) followUp(p, o);
    changed ||= projections.some((p) => p.userId === who.userId && p.change !== null);
    return { refreshed: true, changed };
  } catch (err) {
    logger.warn("[billing] store refresh failed", { store: shown.store, error: err instanceof BillingProviderError ? err.kind : "error" });
    return { refreshed: false, changed };
  }
}

export type StoreReconcileTally = { checked: number; changed: number; failed: number; webEnded: number; webPending: number };

/** The daily task. Stops taking purchases at `deadlineMs`. */
export async function reconcileStores(o: { env: StoreEnv; now: Date; clock: () => number; deadlineMs: number; after: (task: () => unknown) => void; syncClaims: (userId: bigint) => Promise<unknown> }): Promise<StoreReconcileTally> {
  const tally: StoreReconcileTally = { checked: 0, changed: 0, failed: 0, webEnded: 0, webPending: 0 };
  // First what costs a member money: a web subscription that a store purchase replaced and that is not ended yet.
  const due = await prisma.webhookEvent.findMany({ where: { provider: "effect", type: REPLACED_WEB_EFFECT, OR: [{ status: "error" }, { status: null }] }, orderBy: { receivedAt: "asc" }, take: 20 });
  for (const e of due) {
    if (o.clock() >= o.deadlineMs) return tally;
    const ok = e.userId !== null && (await endReplacedWebSubscription(e.userId, e.eventId.slice(`effect:${REPLACED_WEB_EFFECT}:`.length)));
    if (ok) tally.webEnded++;
    else tally.webPending++;
  }
  const ids = await prisma.$queryRawUnsafe<{ id: string }[]>(STORE_CANDIDATES_SQL, o.now.toISOString(), STORE_RECONCILE_LIMIT);
  let failedInARow = 0;
  for (const { id } of ids) {
    if (o.clock() >= o.deadlineMs || failedInARow >= 3) break;
    const purchase = await prisma.storePurchase.findUnique({ where: { id } });
    if (!purchase) continue;
    tally.checked++;
    try {
      const { projections } = await refreshPurchase(purchase, { env: o.env, now: o.now, source: "reconcile" });
      for (const p of projections) followUp(p, o);
      if (projections.some((p) => p.change)) tally.changed++;
      failedInARow = 0;
    } catch (err) {
      tally.failed++;
      failedInARow++;
      logger.warn("[billing] store purchase not reconciled", { purchase: id, error: err instanceof BillingProviderError ? err.kind : err instanceof Error ? err.name : "unknown" });
    }
  }
  return tally;
}
