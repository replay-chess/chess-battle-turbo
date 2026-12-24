// What the stores tell us (app/api/webhook/{app-store,google-play}): one verified, first-seen notification → the
// record of the purchase it is about → the member's row. The routes verify the sender and claim the notification id;
// this runs inside processWebhook, so throwing means "deliver it again".
//
// An Apple notification carries the state (signed again inside it); a Google one only says which purchase changed, and
// the state is read from Google. Either way the record's own ordering makes late, repeated and crossed deliveries safe.
import "server-only";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { WebhookOutcome } from "@/lib/webhooks/record";
import { BillingProviderError } from "../providers/types";
import { verifyAppStoreJws } from "./apple/jws";
import { appleEnvironment, appleFacts, AppleNotification, AppleRenewal, AppleTransaction, readApple } from "./apple/map";
import type { AppStoreConfig, GooglePlayConfig } from "./config";
import { PurchaseRefusedError } from "./errors";
import { playPurchaseKey, voidedFacts, type PlayNotification } from "./google/map";
import type { GooglePlayApi } from "./google/api";
import { acknowledge, readPlay, recordPlay } from "./iap.server";
import { auditBilling, type Projection } from "./project.server";
import { projectOwners, recordPurchase, type Recorded } from "./purchases.server";

export type StoreWebhookOutcome = WebhookOutcome & { userRef?: string | null; projections?: Projection[] };

const ignored = (error: string): StoreWebhookOutcome => ({ status: "ignored", changed: false, error });

/** The parts of a notification kept on webhook_events (no signed payloads, no tokens). */
export type AppleSigned = { notification: AppleNotification; tx: AppleTransaction | null; renewal: AppleRenewal | null };

/** Is a verified notification about our app? (Anyone can point their own app's notifications at our URL.) */
export function isOurApp(config: AppStoreConfig, n: AppleNotification): boolean {
  if (!n.data) return true;
  if (n.data.bundleId !== config.bundleId) return false;
  return n.data.environment !== "Production" || (config.appleId !== null && n.data.appAppleId === config.appleId);
}

/** Opens the signed parts inside a notification (each verified on its own). */
export function openNotification(notification: AppleNotification, now: Date): AppleSigned {
  const data = notification.data;
  return {
    notification,
    tx: data?.signedTransactionInfo ? readApple(AppleTransaction, verifyAppStoreJws(data.signedTransactionInfo, now)) : null,
    renewal: data?.signedRenewalInfo ? readApple(AppleRenewal, verifyAppStoreJws(data.signedRenewalInfo, now)) : null,
  };
}

export async function handleAppleNotification(config: AppStoreConfig, signed: AppleSigned, now: Date): Promise<StoreWebhookOutcome> {
  const { notification, tx, renewal } = signed;
  if (notification.notificationType === "TEST" || !tx) return ignored("no_purchase");
  try {
    const known = { ...(notification.data?.status === undefined ? {} : { status: notification.data.status }), ...(renewal ? { renewal } : {}) };
    const facts = appleFacts(config, tx, now, known);
    if (appleEnvironment(notification.data!.environment) !== facts.environment) return ignored("purchase_invalid");
    const { native } = config.environments;
    if (native === "sandbox" && facts.environment === "production") return ignored("purchase_wrong_environment");
    // A test purchase told to the live server counts only when a member who may use one has claimed it (App Review).
    const recorded = await recordPurchase({ facts, knownOnly: facts.environment !== native, now });
    if (!recorded) return ignored("purchase_wrong_environment");
    if (facts.status === "cancelled") {
      await auditBilling("billing.store_refund", recorded.purchase.userId, recorded.purchase.id, { store: "app_store", kind: notification.notificationType.toLowerCase() }, "WEBHOOK");
    }
    return await outcomeOf(recorded, now);
  } catch (err) {
    if (err instanceof PurchaseRefusedError) return refused(err, "app_store");
    throw err;
  }
}

export async function handlePlayNotification(play: { config: GooglePlayConfig; api: GooglePlayApi }, n: PlayNotification, now: Date): Promise<StoreWebhookOutcome> {
  if (n.packageName !== play.config.packageName) return ignored("another_app");
  if (n.kind === "other") return ignored("no_purchase");
  const lifetime = n.kind === "product" || (n.kind === "voided" && n.product === "lifetime");
  try {
    let productId = n.kind === "product" ? n.productId : "";
    if (n.kind === "voided" && lifetime) {
      const known = await prisma.storePurchase.findUnique({ where: { store_purchaseKey: { store: "google_play", purchaseKey: playPurchaseKey(n.purchaseToken) } }, select: { productId: true } });
      productId = known?.productId ?? play.config.products.find((p) => p.planKey === "lifetime")?.productId ?? "";
    }
    const read = await readPlay(play, lifetime ? "lifetime" : "subscription", productId, n.purchaseToken);
    if (!read.facts) return ignored("pending");
    const { native } = play.config.environments;
    if (native === "sandbox" && read.facts.environment === "production") return ignored("purchase_wrong_environment");
    const voided = n.kind === "voided" && n.full ? voidedFacts(read.facts, n.orderId, read.facts.sourceAt) : null;
    const facts = voided ?? read.facts;
    const recorded = await recordPlay(read, facts, n.purchaseToken, { knownOnly: facts.environment !== native, now });
    if (!recorded) return ignored("purchase_wrong_environment");
    if (n.kind === "voided") {
      await auditBilling("billing.store_refund", recorded.purchase.userId, recorded.purchase.id, { store: "google_play", kind: voided ? "voided" : "earlier_or_partial" }, "WEBHOOK");
    }
    const outcome = await outcomeOf(recorded, now);
    await acknowledge(play, recorded, read, n.purchaseToken);
    return outcome;
  } catch (err) {
    if (err instanceof PurchaseRefusedError) return refused(err, "google_play");
    // A purchase Google no longer knows (long expired): there is nothing left to learn about it.
    if (err instanceof BillingProviderError && err.kind === "not_found") return ignored("not_found");
    throw err;
  }
}

function refused(err: PurchaseRefusedError, store: string): StoreWebhookOutcome {
  logger.warn("[billing] store notification ignored", { store, reason: err.reason });
  return ignored(err.reason);
}

async function outcomeOf(recorded: Recorded, now: Date): Promise<StoreWebhookOutcome> {
  const projections = await projectOwners(recorded, { now, source: "webhook" });
  const { purchase } = recorded;
  // No owner yet: the member's app or their next refresh will claim it.
  if (purchase.userId === null) return { status: "unmatched", changed: projections.some((p) => p.change), projections };
  const own = projections.find((p) => p.userId === purchase.userId);
  return { status: "applied", changed: projections.some((p) => p.change), userId: purchase.userId, userRef: own?.userRef ?? null, projections };
}
