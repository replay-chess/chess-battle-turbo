// The record of a store purchase (table store_purchases): who it belongs to, and what its store said last. One
// transaction per statement; the member's users row is written afterwards from the record (./project.server.ts).
//
// Whose is it? The app gives the store the member's own id (`storeToken`, ./facts.ts) with every purchase, and the store
// repeats it in everything it says about it. So:
//   * a purchase without that id is refused (nobody can prove whose it is);
//   * a purchase that names another member, or already belongs to one, is refused and nothing is written;
//   * a notification that arrives before the app's own request is recorded without an owner; the first request or refresh
//     of the member it names claims it;
//   * the buyer may move a subscription by buying its next period from another ReplayChess account: the store then names
//     that one, and the first account stops showing it;
//   * a purchase whose account was deleted may be claimed by the account the buyer opens next.
import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma, StorePurchase } from "@repo/db";
import { openSealed, sealedKid, sealText } from "@repo/domain/account/seal";
import { ApiError } from "@/lib/api/api-error";
import { logger } from "@/lib/logger";
import { p10WebEnv } from "@/lib/p10/env.server";
import { prisma } from "@/lib/prisma";
import type { ApplySource } from "../entitlement";
import { FANOUT_USER_SQL, type FanoutUser } from "../fanout";
import { BillingConfigError, BillingProviderError } from "../providers/types";
import { checkTrialLedger, recordTrialLedger } from "../trial-ledger";
import { PurchaseRefusedError } from "./errors";
import { mergePurchase, purchaseFromFacts, storeTokenOf, type StoreFacts } from "./facts";
import { auditBilling, firstTime, projectUser, type Projection } from "./project.server";
import { storePepper, storeTokenFor } from "./token";

const TX = { maxWait: 5_000, timeout: 10_000 } as const;

export type Claimant = { userId: bigint; userRef: string };

export type RecordInput = {
  facts: StoreFacts;
  /** The signed-in member who presents the purchase; absent for a store's notification and the daily task. */
  claim?: Claimant;
  /** Do nothing for a purchase we do not know yet (a test purchase told to the live server). */
  knownOnly?: boolean;
  /** Refuse a purchase we do not know yet: its signed transaction is too old to be trusted on its own. */
  refuseNew?: boolean;
  /** Google: the token itself (stored sealed), and the purchase this one replaced. */
  purchaseToken?: string;
  linkedKey?: string | null;
  now: Date;
};

export type Recorded = {
  purchase: StorePurchase;
  /** Members whose row must be projected, a former owner first (it holds the unique subscription id). */
  owners: bigint[];
};

function sealPurchaseToken(token: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(sealText(token, p10WebEnv().accountDataKeys));
}

/** Nothing stored yet, or sealed with a key that is no longer the ring's first: the daily read re-seals live purchases. */
function wantsSeal(tokenEnc: Uint8Array | null): boolean {
  return !tokenEnc || sealedKid(tokenEnc) !== p10WebEnv().accountDataKeys[0]?.kid;
}

/** The purchase token of a Google row, or null when it cannot be opened (its key left the ring). */
export function openPurchaseToken(purchase: Pick<StorePurchase, "id" | "tokenEnc">): string | null {
  if (!purchase.tokenEnc) return null;
  try {
    return openSealed(purchase.tokenEnc, p10WebEnv().accountDataKeys);
  } catch {
    logger.error("[billing] a stored purchase token does not open", new Error("store_token_sealed"), { purchase: purchase.id });
    return null;
  }
}

async function lockByKey(tx: Prisma.TransactionClient, store: string, purchaseKey: string): Promise<StorePurchase | null> {
  await tx.$queryRawUnsafe(`SELECT id FROM store_purchases WHERE store = $1 AND "purchaseKey" = $2 FOR UPDATE`, store, purchaseKey);
  return tx.storePurchase.findUnique({ where: { store_purchaseKey: { store, purchaseKey } } });
}

/** Records one statement. null: `knownOnly` and unknown. Throws PurchaseRefusedError (then nothing was written). */
export async function recordPurchase(input: RecordInput): Promise<Recorded | null> {
  const { claim, now } = input;
  const pepper = storePepper();
  if (!pepper) throw new BillingConfigError("HASH_PEPPER must be set for store purchases");
  let facts = input.facts;
  return prisma.$transaction(async (tx) => {
    // The replaced purchase first, always in this order (old, new), so two deliveries cannot wait for each other.
    const linked = input.linkedKey && input.linkedKey !== facts.purchaseKey ? await lockByKey(tx, facts.store, input.linkedKey) : null;
    if (linked && facts.accountToken === null) facts = { ...facts, accountToken: linked.accountToken };
    const inherited = linked && linked.accountToken !== null && linked.accountToken === facts.accountToken ? linked.userId : null;

    let stored = await lockByKey(tx, facts.store, facts.purchaseKey);
    if (!stored) {
      if (input.knownOnly) return null;
      if (input.refuseNew) throw new PurchaseRefusedError("purchase_stale");
      const first = purchaseFromFacts(facts);
      await tx.storePurchase.createMany({
        data: [{ id: randomUUID(), ...first, userId: inherited, checkedAt: now, ...(input.purchaseToken ? { tokenEnc: sealPurchaseToken(input.purchaseToken) } : {}) }],
        skipDuplicates: true, // another delivery of the same purchase got there first: go on from its row
      });
      stored = (await lockByKey(tx, facts.store, facts.purchaseKey))!;
    }
    const merged = mergePurchase(stored, facts);
    const next = { ...stored, ...merged };
    const owners: bigint[] = [];

    if (stored.userId !== null && merged && merged.accountToken !== stored.accountToken) {
      const owner = await tx.user.findUnique({ where: { id: stored.userId }, select: { referenceId: true } });
      if (!owner || storeTokenOf(owner.referenceId, pepper) !== merged.accountToken) {
        owners.push(stored.userId);
        next.userId = null;
        next.releasedAt = null;
      }
    }
    if (claim && next.userId !== claim.userId) {
      if (next.userId !== null) throw new PurchaseRefusedError("purchase_in_use");
      const named = next.accountToken !== null && next.accountToken === storeTokenOf(claim.userRef, pepper);
      if (!named && next.releasedAt === null) throw new PurchaseRefusedError(next.accountToken === null ? "purchase_unbound" : "purchase_in_use");
      next.userId = claim.userId;
      next.releasedAt = null;
    }

    const purchase = await tx.storePurchase.update({
      where: { id: stored.id },
      data: {
        ...(merged ?? {}),
        userId: next.userId,
        releasedAt: next.releasedAt,
        checkedAt: now,
        ...(input.purchaseToken && wantsSeal(stored.tokenEnc) ? { tokenEnc: sealPurchaseToken(input.purchaseToken) } : {}),
      },
    });
    if (linked && linked.status !== "expired" && linked.status !== "cancelled") {
      const end = linked.currentPeriodEnd && linked.currentPeriodEnd.getTime() < facts.sourceAt.getTime() ? linked.currentPeriodEnd : facts.sourceAt;
      await tx.storePurchase.update({
        where: { id: linked.id },
        data: { status: "expired", rawStatus: "replaced", currentPeriodEnd: end, cancelAtPeriodEnd: false, scheduledPlanKey: null, scheduledChangeAt: null, sourceAt: facts.sourceAt },
      });
      if (linked.userId !== null && linked.userId !== purchase.userId) owners.push(linked.userId);
    }
    if (purchase.userId !== null) owners.push(purchase.userId);
    return { purchase, owners: [...new Set(owners)] };
  }, TX);
}

/** Projects every member a recorded statement touched, and remembers a free trial (one per person, whoever billed it). */
export async function projectOwners(recorded: Recorded, o: { now: Date; source: ApplySource }): Promise<Projection[]> {
  const { purchase } = recorded;
  if (purchase.userId !== null && purchase.trialStartedAt) await noteTrial(purchase.userId, purchase);
  const out: Projection[] = [];
  for (const userId of recorded.owners) {
    const p = await projectUser(userId, o);
    if (p) out.push(p);
  }
  return out;
}

/**
 * The store decides who gets its free trial (by its own account, not ours), so a second trial cannot be refused here; it
 * is written into the ledger, so the web never gives another, and a repeat is audited.
 */
async function noteTrial(userId: bigint, purchase: StorePurchase): Promise<void> {
  const marker = await prisma.webhookEvent.findUnique({ where: { provider_eventId: { provider: "effect", eventId: `effect:store-trial:${purchase.id}` } }, select: { status: true } });
  if (marker) return;
  const user = (await prisma.$queryRawUnsafe<FanoutUser[]>(FANOUT_USER_SQL, userId))[0];
  if (!user) return;
  const person = { email: user.email, handles: user.handles };
  // The markers are pruned after 180 days: an old trial seen again is written again, not reported again.
  const old = purchase.trialStartedAt!.getTime() < Date.now() - 90 * 86_400_000;
  const another = user.trialStartedAt !== null && user.trialStartedAt.getTime() !== purchase.trialStartedAt!.getTime();
  const repeat = !old && (another || (await checkTrialLedger(prisma, person)).hit);
  await recordTrialLedger(prisma, { ...person, firstTrialAt: purchase.trialStartedAt });
  if ((await firstTime("store-trial", purchase.id, userId)) && repeat) {
    await auditBilling("billing.store_trial_repeat", userId, purchase.id, { store: purchase.store });
  }
}

/**
 * Claims the purchases that name this member but have no owner yet (a notification came before the app's request, or
 * the app never got to send it) and projects the row. Cheap: one indexed update, then the projection's own reads.
 */
export async function adoptPurchases(who: Claimant, o: { now: Date; source: ApplySource }): Promise<Projection | null> {
  const token = storeTokenFor(who.userRef);
  if (token) {
    await prisma.storePurchase.updateMany({ where: { accountToken: token, userId: null, releasedAt: null }, data: { userId: who.userId } });
    const trials = await prisma.storePurchase.findMany({ where: { userId: who.userId, trialStartedAt: { not: null } } });
    for (const p of trials) await noteTrial(who.userId, p);
  }
  return projectUser(who.userId, o);
}

/** A refusal or a store failure as the route's answer. The store's own message never reaches the member. */
export function purchaseError(err: unknown): unknown {
  if (err instanceof PurchaseRefusedError) {
    const { reason } = err;
    switch (reason) {
      case "purchase_in_use":
        return new ApiError("conflict", { message: "This purchase belongs to another ReplayChess account.", details: { reason } });
      case "purchase_unbound":
        return new ApiError("conflict", { message: "This purchase was not made for a ReplayChess account.", details: { reason } });
      case "purchase_stale":
        return new ApiError("conflict", { message: "This purchase is too old to check. Restore your purchases and try again.", details: { reason } });
      case "purchase_product_unknown":
        return new ApiError("validation_failed", { message: "This plan is not available right now.", details: { reason } });
      case "purchase_wrong_environment":
        return new ApiError("validation_failed", { message: "This purchase was made in a different environment.", details: { reason } });
      case "purchase_invalid":
        return new ApiError("validation_failed", { message: "This purchase could not be verified.", details: { reason } });
    }
  }
  if (err instanceof BillingConfigError) return new ApiError("not_configured", { message: "Store purchases are not available right now.", cause: err });
  if (err instanceof BillingProviderError) {
    if (err.kind === "not_found") return new ApiError("validation_failed", { message: "This purchase could not be verified.", details: { reason: "purchase_invalid" }, cause: err });
    return new ApiError("upstream_unavailable", {
      message: "The store did not answer. Your purchase is safe; try again in a moment.",
      details: { kind: err.kind === "timeout" ? "timeout" : "error", provider: "billing" },
      cause: err,
    });
  }
  return err;
}
