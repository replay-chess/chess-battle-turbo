-- Native push tokens (docs/native R9; docs/native/analysis/10-play-tournaments-social.md §9.5, B6): the iOS and Android
-- apps' devices live in push_subscriptions next to the browsers'. `transport` says how a row is reached; `endpoint`
-- stays the one unique address: a push service URL, `apns:<env>:<hex token>` or `fcm:<token>`. So every "has a device"
-- query, the 20-device limit, the device list, delete and test keep working as they are.
--
-- Expand-only and safe on a database with data: every existing row is a browser's (the default), ADD COLUMN with a
-- constant default is metadata only, and the CHECK scans one small table. Re-runnable. No role file changes: the grants
-- on push_subscriptions are per table (replay_app.p10.sql, replay_worker.p10.sql), so they cover the new columns.
-- Deploy order: this migration, then the worker, then the web. A worker from before this change takes a native row for a
-- dead endpoint and deletes it, so no native token may be stored while one is running.
-- Apply with `prisma migrate deploy` only.
SET lock_timeout = '5s';

ALTER TABLE "push_subscriptions"
  ADD COLUMN IF NOT EXISTS "transport"  VARCHAR(8) NOT NULL DEFAULT 'webpush',
  ADD COLUMN IF NOT EXISTS "apnsEnv"    VARCHAR(10),
  ADD COLUMN IF NOT EXISTS "appId"      VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "deviceId"   VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "appVersion" VARCHAR(20),
  ALTER COLUMN "p256dh" DROP NOT NULL,
  ALTER COLUMN "auth"   DROP NOT NULL;

ALTER TABLE "push_subscriptions" DROP CONSTRAINT IF EXISTS "push_subscriptions_transport_check";
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_transport_check" CHECK (
  ("transport" = 'webpush' AND "p256dh" IS NOT NULL AND "auth" IS NOT NULL)
  OR ("transport" = 'apns' AND "apnsEnv" IS NOT NULL AND "apnsEnv" IN ('sandbox', 'production') AND "appId" IS NOT NULL AND "deviceId" IS NOT NULL)
  OR ("transport" = 'fcm' AND "appId" IS NOT NULL AND "deviceId" IS NOT NULL));

-- An install's row by its own id (a token refresh, a sign-out). Partial, so it is listed in prisma/protected-indexes.txt.
CREATE INDEX IF NOT EXISTS "push_subscriptions_deviceId_idx" ON "push_subscriptions" ("deviceId") WHERE "deviceId" IS NOT NULL;
