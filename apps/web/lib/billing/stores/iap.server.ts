// What the two endpoints of the apps do (app/api/billing/iap/{apple,google}): verify what the store gave the app, record
// it for the signed-in member, write the membership, answer with it. docs/runbooks/store-billing.md "How it works".
import "server-only";
import { p10WebEnv } from "@/lib/p10/env.server";
import type { IapData } from "@repo/contracts/http/iap";
import { ApiError } from "@/lib/api/api-error";
import { entitlementOf, isPaywallEnabled } from "@/lib/auth/membership";
import type { Viewer } from "@/lib/auth/viewer";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { summarizeUserEntitlement } from "../entitlement";
import { membershipFromDb, readBillingRow } from "../membership-actions.server";
import { BillingConfigError, BillingProviderError } from "../providers/types";
import { appStoreApi, type AppStoreApi } from "./apple/api";
import { AppStoreJwsError, verifyAppStoreJws } from "./apple/jws";
import { appleFacts, AppleTransaction, readApple } from "./apple/map";
import { appStoreConfig, environmentAllowed, googlePlayConfig, playPlanOf, type AppStoreConfig, type GooglePlayConfig, type StoreEnv } from "./config";
import { PurchaseRefusedError } from "./errors";
import { purchaseEntitled, type StoreFacts } from "./facts";
import { googlePlayApi, type GooglePlayApi } from "./google/api";
import { playProductFacts, playPurchaseKey, playSubscriptionFacts, type PlayRead } from "./google/map";
import { isStoreId, type StoreId } from "./ids";
import { followUp } from "./project.server";
import { projectOwners, purchaseError, recordPurchase, type Recorded } from "./purchases.server";

/** Without the App Store Server API a signed transaction is only trusted on its own while it is this fresh. */
export const APPLE_TRUST_MS = 7 * 86_400_000;

export type IapContext = { viewer: Viewer; now: Date; after: (task: () => unknown) => void; syncClaims: (userId: bigint) => Promise<unknown>; env: StoreEnv };

const off = () => new ApiError("not_configured", { message: "Store purchases are not available right now." });

/** The App Store settings and API client, or null when the switch is off. Throws BillingConfigError. */
export function appStore(env: StoreEnv): { config: AppStoreConfig; api: AppStoreApi | null } | null {
  const config = appStoreConfig(env);
  return config && { config, api: config.api ? appStoreApi({ ...config.api, bundleId: config.bundleId }) : null };
}

/** The Google Play settings and API client, or null when the switch is off. Throws BillingConfigError. */
export function googlePlay(env: StoreEnv): { config: GooglePlayConfig; api: GooglePlayApi } | null {
  const config = googlePlayConfig(env);
  if (!config) return null;
  if (p10WebEnv(env).accountDataKeys.length === 0) throw new BillingConfigError("ACCOUNT_DATA_KEYS must be set: purchase tokens are stored sealed");
  return { config, api: googlePlayApi(config) };
}

/** Reads a Play purchase as it is now. The time is taken before the request: a later read is a newer statement. */
export async function readPlay(play: { config: GooglePlayConfig; api: GooglePlayApi }, kind: "subscription" | "lifetime", productId: string, purchaseToken: string): Promise<PlayRead> {
  const readAt = new Date();
  return kind === "subscription"
    ? playSubscriptionFacts(play.config, purchaseToken, await play.api.subscription(purchaseToken), readAt)
    : playProductFacts(play.config, productId, purchaseToken, await play.api.product(productId, purchaseToken), readAt);
}

export async function claimApplePurchase(signedTransaction: string, ctx: IapContext): Promise<IapData> {
  try {
    const store = appStore(ctx.env);
    if (!store) throw off();
    const { config, api } = store;
    const { now } = ctx;
    const posted = readApple(AppleTransaction, verify(signedTransaction, now));
    let facts = appleFacts(config, posted, now);
    if (!environmentAllowed(config.environments, facts.environment, ctx.viewer.ref)) throw new PurchaseRefusedError("purchase_wrong_environment");
    // Nothing in the posted transaction is a secret, so it proves a purchase, not that it still stands: ask Apple.
    let confirmed = false;
    if (api) {
      try {
        const read = facts.planKey === "lifetime" ? await api.transaction(posted.transactionId, facts.environment) : await api.subscription(posted.originalTransactionId, facts.environment);
        facts = appleFacts(config, read.tx, now, read);
        confirmed = true;
      } catch (err) {
        if (!(err instanceof BillingProviderError)) throw err;
        logger.warn("[billing] App Store Server API read failed; using the signed transaction", { kind: err.kind, code: err.code ?? "" });
      }
    }
    const refuseNew = !confirmed && now.getTime() - posted.signedDate > APPLE_TRUST_MS;
    const recorded = (await recordPurchase({ facts, claim: claimant(ctx), refuseNew, now }))!;
    return await answer(recorded, "app_store", ctx);
  } catch (err) {
    throw purchaseError(err);
  }
}

function verify(jws: string, now: Date): Record<string, unknown> {
  try {
    return verifyAppStoreJws(jws, now);
  } catch (err) {
    if (!(err instanceof AppStoreJwsError)) throw err;
    logger.warn("[billing] a posted App Store transaction did not verify", { problem: err.problem });
    throw new PurchaseRefusedError("purchase_invalid");
  }
}

const claimant = (ctx: IapContext) => ({ userId: ctx.viewer.id, userRef: ctx.viewer.ref });

export async function claimGooglePurchase(body: { productId: string; purchaseToken: string }, ctx: IapContext): Promise<IapData> {
  try {
    const play = googlePlay(ctx.env);
    if (!play) throw off();
    const known = play.config.products.find((p) => p.productId === body.productId);
    if (!known) throw new PurchaseRefusedError("purchase_product_unknown");
    const read = await readPlay(play, known.planKey === "lifetime" ? "lifetime" : "subscription", body.productId, body.purchaseToken);
    if (!read.facts) {
      const plan = playPlanOf(play.config, body.productId, known.basePlanId) ?? known.planKey;
      return { ...(await membershipNow(ctx)), purchase: { store: "google_play", plan, status: "pending", result: "pending" } };
    }
    if (!environmentAllowed(play.config.environments, read.facts.environment, ctx.viewer.ref)) throw new PurchaseRefusedError("purchase_wrong_environment");
    const recorded = await recordPlay(read, read.facts, body.purchaseToken, { claim: claimant(ctx), now: ctx.now });
    const data = await answer(recorded!, "google_play", ctx);
    // Only after the membership is written: an acknowledged purchase is no longer refunded by itself.
    await acknowledge(play, recorded!, read, body.purchaseToken);
    return data;
  } catch (err) {
    throw purchaseError(err);
  }
}

export function recordPlay(read: PlayRead, facts: StoreFacts, purchaseToken: string, o: Pick<Parameters<typeof recordPurchase>[0], "claim" | "knownOnly" | "now">): Promise<Recorded | null> {
  return recordPurchase({ ...o, facts, purchaseToken, linkedKey: read.linkedToken ? playPurchaseKey(read.linkedToken) : null });
}

/** Tells Google the member has what they paid for (else it refunds after three days). A failure is tried again daily. */
export async function acknowledge(play: { api: GooglePlayApi }, recorded: Recorded, read: PlayRead, purchaseToken: string): Promise<void> {
  const { purchase } = recorded;
  if (purchase.acknowledgedAt || purchase.userId === null || !["active", "past_due", "on_hold", "paused"].includes(purchase.status)) return;
  if (!read.acknowledged) {
    try {
      await play.api.acknowledge(purchase.planKey === "lifetime" ? "product" : "subscription", purchase.productId, purchaseToken);
    } catch (err) {
      logger.error("[billing] a Google Play purchase is not acknowledged yet", err instanceof Error ? err : new Error("unknown"), { purchase: purchase.id });
      return;
    }
  }
  await prisma.storePurchase.update({ where: { id: purchase.id }, data: { acknowledgedAt: new Date() }, select: { id: true } });
}

async function membershipNow(ctx: IapContext): Promise<Pick<IapData, "entitlement" | "membership">> {
  const db = prisma as unknown as Parameters<typeof readBillingRow>[0];
  const row = await readBillingRow(db, ctx.viewer.id);
  return {
    entitlement: entitlementOf(summarizeUserEntitlement(row, ctx.now), { role: row.role, billingCustomerId: row.billingCustomerId, now: ctx.now, paywallEnabled: isPaywallEnabled() }),
    membership: await membershipFromDb({ db, now: ctx.now, env: ctx.env }, ctx.viewer.id),
  };
}

async function answer(recorded: Recorded, store: StoreId, ctx: IapContext): Promise<IapData> {
  const { purchase } = recorded;
  const projections = await projectOwners(recorded, { now: ctx.now, source: "api" });
  for (const p of projections) followUp(p, ctx);
  const mine = projections.find((p) => p.userId === ctx.viewer.id);
  const live = purchaseEntitled(purchase, ctx.now);
  const result = !live ? "not_active" : mine?.holds === purchase.id ? "applied" : mine?.holds ? "beside_store" : "beside_web";
  return {
    ...(await membershipNow(ctx)),
    purchase: {
      store: isStoreId(purchase.store) ? purchase.store : store,
      plan: purchase.planKey as IapData["purchase"]["plan"],
      status: purchase.status as IapData["purchase"]["status"],
      result,
    },
  };
}
