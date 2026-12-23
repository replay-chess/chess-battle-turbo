-- Billing provider move (payments provider replaced; the billing module is provider-neutral, docs/decisions.md "Billing
-- provider"). Expand-only and safe on a database with data:
--   * users."billingProvider" / "billingCustomerId": the provider-neutral customer link that replaces the retired
--     provider-specific customer column (kept, unread and unwritten, until a later contraction migration). Nullable,
--     no default: metadata-only ADD COLUMN, no table rewrite, legacy writers keep inserting. Nothing is backfilled:
--     the retired column holds the previous provider's ids, which the new adapter cannot use.
--   * users."providerSubscriptionStatus": the provider's raw status string beside our own vocabulary
--     ("subscriptionStatus"), for audit and drift checks only (never read by an entitlement rule).
--   * users."moneyBackRefundedAt": when this member's one money-back refund (the 15-day guarantee) was issued.
--   * trial_ledger."moneyBackAt": the same fact keyed by the email hash, so it survives account deletion (one money-back
--     refund per person, as one trial per person).
--   * account_deletions."billingCustomerId" / "billingSubscriptionId": the deletion outbox's provider-neutral ids
--     (the purge step `billing_cancel`); the retired provider-specific columns stay until contraction.
-- The unique index is built inside the migration (users is small: < 10 000 rows in every environment, P13 §6.2).
-- Re-runnable (IF NOT EXISTS). Apply with `prisma migrate deploy` only (never `prisma db push`, never `migrate dev` on
-- a shared database).
SET lock_timeout = '5s';

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "billingProvider" VARCHAR(16),
ADD COLUMN IF NOT EXISTS "billingCustomerId" VARCHAR(100),
ADD COLUMN IF NOT EXISTS "providerSubscriptionStatus" VARCHAR(32),
ADD COLUMN IF NOT EXISTS "moneyBackRefundedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "users_billingCustomerId_key" ON "users"("billingCustomerId");

ALTER TABLE "trial_ledger" ADD COLUMN IF NOT EXISTS "moneyBackAt" TIMESTAMP(3);

ALTER TABLE "account_deletions" ADD COLUMN IF NOT EXISTS "billingCustomerId" VARCHAR(100),
ADD COLUMN IF NOT EXISTS "billingSubscriptionId" VARCHAR(100);
