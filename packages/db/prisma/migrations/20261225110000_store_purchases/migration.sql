-- Store purchases (native apps: App Store and Google Play, docs/runbooks/store-billing.md). One row per store purchase:
-- the subscription (Apple's original transaction, Google's purchase token) or the one-time lifetime purchase. The
-- member's users row stays the single read model of the membership (it is written from this table by
-- apps/web/lib/billing/stores/project.server.ts); this table is the record of what each store said last, so a purchase
-- beside a web subscription is never lost, webhooks may arrive in any order, and a purchase belongs to one account.
--   * "userId" is ON DELETE SET NULL and "releasedAt" is written by the deletion transaction: a store subscription
--     outlives the account (only the buyer can cancel it) and may be claimed by a later account.
--   * "purchaseKey": Apple's original transaction id, or sha256hex of Google's purchase token. The token itself is only
--     stored sealed ("tokenEnc", ACCOUNT_DATA_KEYS): the server needs it to re-read and acknowledge.
--   * "accountToken": the per-user UUID the app gave the store (appAccountToken / obfuscatedAccountId), so a webhook
--     that arrives before the app's own request can be matched later. Not an address, not a name.
--   * ("periodStartAt", "sourceAt") is the ordering key: the transaction's own period, then the store's signed time
--     (Apple) or the time the server started the read (Google). Never the time a row was written.
-- Expand-only: one new table, nothing existing is altered, so it is safe on a database with data and the previous
-- release keeps running. Re-runnable (IF NOT EXISTS). Apply with `prisma migrate deploy` only (never `prisma db push`,
-- never `migrate dev` on a shared database).
SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "store_purchases" (
    "id" TEXT NOT NULL,
    "userId" BIGINT,
    "store" VARCHAR(16) NOT NULL,
    "purchaseKey" VARCHAR(64) NOT NULL,
    "productId" VARCHAR(200) NOT NULL,
    "planKey" VARCHAR(8) NOT NULL,
    "environment" VARCHAR(12) NOT NULL,
    "accountToken" VARCHAR(64),
    "status" VARCHAR(16) NOT NULL,
    "rawStatus" VARCHAR(64) NOT NULL,
    "purchasedAt" TIMESTAMP(3) NOT NULL,
    "periodStartAt" TIMESTAMP(3) NOT NULL,
    "currentPeriodEnd" TIMESTAMP(3),
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "scheduledPlanKey" VARCHAR(8),
    "scheduledChangeAt" TIMESTAMP(3),
    "trialStartedAt" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "pausedAt" TIMESTAMP(3),
    "latestTransactionId" VARCHAR(80),
    "revokedTransactionId" VARCHAR(80),
    "tokenEnc" BYTEA,
    "acknowledgedAt" TIMESTAMP(3),
    "sourceAt" TIMESTAMP(3) NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_purchases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "store_purchases_store_purchaseKey_key" ON "store_purchases"("store", "purchaseKey");
CREATE INDEX IF NOT EXISTS "store_purchases_userId_idx" ON "store_purchases"("userId");
CREATE INDEX IF NOT EXISTS "store_purchases_accountToken_idx" ON "store_purchases"("accountToken");
CREATE INDEX IF NOT EXISTS "store_purchases_status_currentPeriodEnd_idx" ON "store_purchases"("status", "currentPeriodEnd");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'store_purchases_userId_fkey') THEN
    ALTER TABLE "store_purchases" ADD CONSTRAINT "store_purchases_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
