-- users."lastCheckoutSessionId": the provider checkout this user last started. Written with the pending checkout and,
-- unlike "pendingCheckoutSessionId", never cleared when the purchase lands (fanout CLEAR_PENDING_SQL) or the pending
-- checkout goes stale. The activation page uses it to tell a member's own checkout return ("Thanks for joining") from a
-- checkout id that is not theirs ("You're already a member"), from the database alone (dev tester pass 293eb2ee).
-- Expand-only and safe on a database with data: nullable, no default, metadata-only ADD COLUMN, no backfill.
-- Re-runnable (IF NOT EXISTS). Apply with `prisma migrate deploy` only.
SET lock_timeout = '5s';

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "lastCheckoutSessionId" VARCHAR(80);
