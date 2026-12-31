-- M10 (Phase 10): profile, settings, membership and notifications (phase-10 plan 6.1-6.5).
-- Generated with `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma
-- --shadow-database-url <local Docker Postgres 17> --script`, then hand-edited (the M5/M9 pattern):
--   * the six JobKind values are m10a's (own file, one release earlier); the C3 FK and NOT NULL changes are
--     20261202100200_c3_user_fk_set_null and 20261202100300_c3v_validate_user_fks (owner-confirmed, plan 6.7), so
--     this file is expand-only: four enums, new nullable or defaulted columns, eight tables, their indexes and FKs;
--   * re-runnable: every CREATE TYPE and ADD CONSTRAINT sits in a duplicate_object guard, columns, tables and indexes
--     use IF NOT EXISTS (tournament_participants."displayName" is shared with P12: whichever phase merges first
--     creates it, the other's IF NOT EXISTS is a no-op);
--   * lock_timeout bounds the ACCESS EXCLUSIVE moments on users / user_settings / tournament_participants (catalogue
--     only: every new column is nullable or has a constant default, so no table rewrite);
--   * the raw SQL of plan 6.4 (partial indexes Prisma does not model, user_settings fillfactor) comes last; every
--     hand-written index name is in prisma/protected-indexes.txt so scripts/db/check-drift.ts never reads it as drift.
-- Role grants for the new tables and columns: packages/db/scripts/roles/*.p10.sql.
-- Apply with `prisma migrate deploy` only (never `prisma db push`, never `migrate dev` on Neon).
SET lock_timeout = '5s';

-- CreateEnum
DO $$ BEGIN CREATE TYPE "ProfileVisibility" AS ENUM ('PUBLIC', 'PRIVATE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "NotificationKind" AS ENUM ('CHALLENGE', 'TOURNAMENT_STARTING', 'TOURNAMENT_NEW', 'REVIEW_READY', 'MISTAKES_DUE', 'WEEKLY_PROGRESS', 'IMPORT_DONE', 'TRIAL_ENDING', 'PAYMENT_FAILED', 'PRODUCT_NEWS', 'ACCOUNT', 'TEST');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'SENT', 'SKIPPED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "ExportStatus" AS ENUM ('QUEUED', 'RUNNING', 'READY', 'FAILED', 'EXPIRED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AlterTable (shared with P12, plan 6.2)
ALTER TABLE "tournament_participants" ADD COLUMN IF NOT EXISTS "displayName" VARCHAR(40);

-- AlterTable
ALTER TABLE "user_settings" ADD COLUMN IF NOT EXISTS "pushOptIns" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "avatarKey" VARCHAR(120),
ADD COLUMN IF NOT EXISTS "avatarUrl" VARCHAR(300),
ADD COLUMN IF NOT EXISTS "bio" VARCHAR(160),
ADD COLUMN IF NOT EXISTS "countryCode" CHAR(2),
ADD COLUMN IF NOT EXISTS "displayName" VARCHAR(24),
ADD COLUMN IF NOT EXISTS "lastPausedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "pausedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "pausedFrom" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "pausedUntil" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "scheduledChangeAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "scheduledPlanKey" VARCHAR(32),
ADD COLUMN IF NOT EXISTS "username" VARCHAR(20),
ADD COLUMN IF NOT EXISTS "usernameChangedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "usernameKey" VARCHAR(20),
ADD COLUMN IF NOT EXISTS "visibility" "ProfileVisibility" NOT NULL DEFAULT 'PUBLIC';

-- CreateTable
CREATE TABLE IF NOT EXISTS "username_history" (
    "oldKey" VARCHAR(20) NOT NULL,
    "oldName" VARCHAR(20) NOT NULL,
    "userId" BIGINT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "username_history_pkey" PRIMARY KEY ("oldKey")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "user_milestones" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "key" VARCHAR(60) NOT NULL DEFAULT '',
    "title" VARCHAR(80) NOT NULL,
    "detail" VARCHAR(160),
    "fen" VARCHAR(100),
    "href" VARCHAR(200),
    "progress" INTEGER NOT NULL DEFAULT 0,
    "target" INTEGER NOT NULL DEFAULT 1,
    "achievedAt" TIMESTAMP(3),
    "notifiedAt" TIMESTAMP(3),
    "defVersion" SMALLINT NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_milestones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "user_blocks" (
    "blockerId" BIGINT NOT NULL,
    "blockedId" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_blocks_pkey" PRIMARY KEY ("blockerId","blockedId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "push_subscriptions" (
    "id" BIGSERIAL NOT NULL,
    "referenceId" TEXT NOT NULL,
    "userId" BIGINT NOT NULL,
    "endpoint" VARCHAR(1024) NOT NULL,
    "p256dh" VARCHAR(120) NOT NULL,
    "auth" VARCHAR(40) NOT NULL,
    "platform" VARCHAR(16) NOT NULL,
    "userAgent" VARCHAR(200),
    "failures" SMALLINT NOT NULL DEFAULT 0,
    "lastSuccessAt" TIMESTAMP(3),
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "notifications" (
    "id" BIGSERIAL NOT NULL,
    "referenceId" TEXT NOT NULL,
    "userId" BIGINT NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "dedupeKey" VARCHAR(120) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "body" VARCHAR(300) NOT NULL,
    "url" VARCHAR(300),
    "data" JSONB,
    "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pushStatus" "DeliveryStatus" NOT NULL DEFAULT 'SKIPPED',
    "emailStatus" "DeliveryStatus" NOT NULL DEFAULT 'SKIPPED',
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "lastError" VARCHAR(300),
    "sentAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "clickedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "data_export_jobs" (
    "id" BIGSERIAL NOT NULL,
    "referenceId" TEXT NOT NULL,
    "userId" BIGINT NOT NULL,
    "status" "ExportStatus" NOT NULL DEFAULT 'QUEUED',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "readyAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "r2Key" VARCHAR(200),
    "bytes" INTEGER,
    "counts" JSONB,
    "error" VARCHAR(300),

    CONSTRAINT "data_export_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "email_budget_days" (
    "day" DATE NOT NULL,
    "total" INTEGER NOT NULL DEFAULT 0,
    "bulk" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "email_budget_days_pkey" PRIMARY KEY ("day")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "account_deletions" (
    "id" TEXT NOT NULL,
    "userRefHash" CHAR(64) NOT NULL,
    "emailHash" CHAR(64) NOT NULL,
    "clerkUserId" VARCHAR(64),
    "dodoCustomerId" VARCHAR(64),
    "dodoSubscriptionId" VARCHAR(64),
    "lichessTokenEnc" BYTEA,
    "emailEnc" BYTEA,
    "r2Prefixes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "posthogDistinctId" VARCHAR(40),
    "source" VARCHAR(8) NOT NULL,
    "steps" JSONB NOT NULL DEFAULT '{}',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "lastError" VARCHAR(500),

    CONSTRAINT "account_deletions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "username_history_userId_idx" ON "username_history"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "user_milestones_userId_achievedAt_idx" ON "user_milestones"("userId", "achievedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "user_milestones_userId_kind_key_key" ON "user_milestones"("userId", "kind", "key");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "user_blocks_blockedId_idx" ON "user_blocks"("blockedId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "push_subscriptions_referenceId_key" ON "push_subscriptions"("referenceId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "push_subscriptions_endpoint_key" ON "push_subscriptions"("endpoint");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "push_subscriptions_userId_idx" ON "push_subscriptions"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_referenceId_key" ON "notifications"("referenceId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_dedupeKey_key" ON "notifications"("dedupeKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "notifications_userId_createdAt_idx" ON "notifications"("userId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "data_export_jobs_referenceId_key" ON "data_export_jobs"("referenceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "data_export_jobs_userId_requestedAt_idx" ON "data_export_jobs"("userId", "requestedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "users_usernameKey_key" ON "users"("usernameKey");

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "username_history" ADD CONSTRAINT "username_history_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "user_milestones" ADD CONSTRAINT "user_milestones_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blockerId_fkey" FOREIGN KEY ("blockerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blockedId_fkey" FOREIGN KEY ("blockedId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "data_export_jobs" ADD CONSTRAINT "data_export_jobs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;


-- ── Raw SQL (plan 6.4): partial indexes Prisma does not model, all in protected-indexes.txt ─────────────────────────
-- Player search prefix (LIKE 'abc%' on a default-collation unique index can't use it)
CREATE INDEX IF NOT EXISTS users_username_prefix_idx ON users ("usernameKey" text_pattern_ops)
  WHERE "usernameKey" IS NOT NULL;
-- Notification dispatcher claim
CREATE INDEX IF NOT EXISTS notifications_pending_idx ON notifications ("runAt")
  WHERE "pushStatus" = 'PENDING' OR "emailStatus" = 'PENDING';
-- Reminder planning (P9 created it with the column in M9; IF NOT EXISTS keeps this a no-op then)
CREATE INDEX IF NOT EXISTS user_settings_reminder_idx ON user_settings ("reminderUtcMinute")
  WHERE "reminderUtcMinute" IS NOT NULL;
-- Deletion outbox retries and the runbook query
CREATE INDEX IF NOT EXISTS account_deletions_open_idx ON account_deletions ("requestedAt")
  WHERE "completedAt" IS NULL;
-- Daily reconcile task: non-terminal subscriptions, oldest refresh first
CREATE INDEX IF NOT EXISTS users_billing_reconcile_idx ON users ("subscriptionUpdatedAt")
  WHERE "subscriptionStatus" IN ('active','on_hold','past_due','paused','pending');
-- Trial reminder backstop: trials ending soon (the task filters cancelAtPeriodEnd and status in the query)
CREATE INDEX IF NOT EXISTS users_trial_ending_idx ON users ("trialEndsAt")
  WHERE "trialEndsAt" IS NOT NULL;
-- Export expiry sweep
CREATE INDEX IF NOT EXISTS data_export_jobs_ready_idx ON data_export_jobs ("expiresAt")
  WHERE status = 'READY';
-- Reports about one user (P12 moderation view; deletion clean-up). P5's table, P10's first writer of reportedUserId
CREATE INDEX IF NOT EXISTS reports_reported_user_idx ON reports ("reportedUserId", "createdAt" DESC)
  WHERE "reportedUserId" IS NOT NULL;
-- HOT updates for prefs PATCHes (no-op when P9 already set it)
ALTER TABLE user_settings SET (fillfactor = 80);

-- ── The worker's only path to an email address (plan 7.8 NOTIFY_DISPATCH, 7.9 Resend) ─────────────────────────────────
-- replay_worker never reads users.email (replay_worker.sql and P4/P6/P7's checks). The dispatcher sends the email
-- channel of one notification at a time: this SECURITY DEFINER function returns the address of that notification's
-- member, and only while its email channel is PENDING (a sent, skipped or failed row returns NULL). EXECUTE is granted
-- to replay_worker by scripts/roles/replay_worker.p10.sql; PUBLIC has none.
CREATE OR REPLACE FUNCTION notification_recipient_email(p_notification_id bigint)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.email
    FROM notifications n
    JOIN users u ON u.id = n."userId"
   WHERE n.id = p_notification_id
     AND n."emailStatus" = 'PENDING'
     AND u."isActive"
$$;
REVOKE ALL ON FUNCTION notification_recipient_email(bigint) FROM PUBLIC;
