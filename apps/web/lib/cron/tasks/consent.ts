/**
 * Cron task `consent-prune` (phase-11 plan §7.7, §6.3, §11 "PII retention"; owner WP-G, registered in the task array
 * by WP-B): cookie-consent proof rows (`consent_records`) are kept 24 months. One DELETE; idempotent (a second run the
 * same day deletes nothing). A seq scan of a small table (≈ 70 B a row); a BRIN index on "createdAt" comes only if the
 * table passes a million rows (plan §6.3).
 */
import type { PrismaClient } from "@repo/db";
import type { CronTask } from "./index";

export type ConsentPruneDb = Pick<PrismaClient, "$executeRawUnsafe">;

const defaultDb = async (): Promise<ConsentPruneDb> => (await import("@/lib/prisma")).prisma;

export function createConsentPrune(db: () => Promise<ConsentPruneDb> = defaultDb): CronTask {
  return {
    name: "consent-prune",
    async run(ctx) {
      const { pruneConsentRecords } = await import("@/lib/data/consent.server");
      return { count: await pruneConsentRecords(await db(), ctx.now) };
    },
  };
}

export const consentPrune = createConsentPrune();
