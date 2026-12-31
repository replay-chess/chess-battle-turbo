-- Billing provider move: the provider-neutral JobKind of the member-email sync job (web → provider customer email).
-- A file of its own (DM §11.1 rule 3: a new enum value cannot be used in the transaction that adds it). The retired
-- provider-specific value stays in the type (an enum value cannot be dropped cheaply) and is no longer written; the
-- worker still drains any row left with it. IF NOT EXISTS makes it a no-op where the value exists. Metadata-only.
-- Apply with `prisma migrate deploy` only.
SET lock_timeout = '5s';

ALTER TYPE "JobKind" ADD VALUE IF NOT EXISTS 'BILLING_CUSTOMER_SYNC';
