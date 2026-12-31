-- M7 (Phase 7): the AI coach. Coach threads and messages, the per-member fair-use meter (local days) and the org-wide
-- daily spend row of the global breaker (phase-07 plan 6.1-6.5).
-- Generated with `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma
-- --shadow-database-url <local Docker Postgres 17> --script`, then hand-edited:
--   * a precondition guard first: every M3/M4/M5 object P7 reads or writes (plan 2.3, 6.1 "columns that already
--     exist") must be there, else the migration fails loudly instead of patching another phase's schema;
--   * lock_timeout guards the FK additions that lock users / games briefly (no existing table is altered);
--   * the script is re-runnable: every CREATE TYPE and ADD CONSTRAINT sits in a duplicate_object guard, tables and
--     indexes use IF NOT EXISTS;
--   * the raw SQL block at the end is what Prisma does not model (plan 6.2): the partial uniques
--     coach_messages_streaming_key (one answer streaming per member: 409 in_flight) and coach_messages_user_client_key
--     (idempotent ask, ON CONFLICT ("userId","clientId") WHERE "clientId" IS NOT NULL), the partial
--     coach_threads_game_idx (the cascade from games), the BRIN coach_messages_created_brin (the 180-day retention),
--     fillfactor 80/70 on the two counter tables (HOT updates) and lz4 on coach_messages.sentences. The four index
--     names are listed in prisma/protected-indexes.txt, so scripts/db/check-drift.ts ignores their DROP INDEX lines.
-- Expand-only: four new enums (new types, not new values of existing types, so the two-release rule does not apply),
-- four new tables, FKs from the new tables only. Nothing touches users, games, player_reviews or mistakes (their P7
-- columns ship in M3/M5). JobKind REVIEW_TEXT ships in M3, so there is no m7a. coach_messages.model is VarChar(100):
-- OpenRouter model ids (`provider/model:variant`) are longer than P3's VarChar(40). Role grants are
-- packages/db/scripts/roles/replay_app.p7.sql and replay_worker.p7.sql, run per branch after this migration.
-- Rollback: turn the `coach` flag off (plan 14.3); the tables stay (dropping them is a contract step for the owner).
-- Apply with `prisma migrate deploy` only. Never `prisma db push` (it drops the partial indexes and the storage
-- settings) and never `prisma migrate dev` against Neon.

SET lock_timeout = '5s';

-- Preconditions (plan 2.3, 6.1): fail loudly when M3/M4/M5 did not ship what P7 depends on.
DO $$
DECLARE
  missing text[] := ARRAY[]::text[];
  col record;
BEGIN
  FOR col IN
    SELECT * FROM (VALUES
      ('users', 'timeZone'), ('users', 'trialStartedAt'), ('users', 'trialEndsAt'), ('users', 'subscriptionStatus'),
      ('users', 'currentPeriodEnd'), ('users', 'cancelAtPeriodEnd'), ('games', 'analysisStatus'),
      ('games', 'startPly'), ('game_players', 'endedAt'), ('game_analyses', 'lines'), ('player_reviews', 'content'),
      ('player_reviews', 'textStatus'), ('player_reviews', 'model'), ('player_reviews', 'promptVersion'),
      ('mistakes', 'texts'), ('mistakes', 'textVerifiedAt'), ('mistakes', 'lastGameId'), ('mistakes', 'lastPly'),
      ('rate_limit_buckets', 'key')
    ) AS t(tbl, name)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = current_schema() AND table_name = col.tbl AND column_name = col.name) THEN
      missing := missing || format('%s.%s', col.tbl, col.name);
    END IF;
  END LOOP;
  FOR col IN
    SELECT * FROM (VALUES ('JobKind', 'REVIEW_TEXT'), ('AnalysisStatus', 'DONE')) AS t(typ, val)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
                    WHERE t.typname = col.typ AND e.enumlabel = col.val) THEN
      missing := missing || format('enum %s.%s', col.typ, col.val);
    END IF;
  END LOOP;
  IF to_regclass('"game_players_userId_endedAt_gameId_idx"') IS NULL THEN
    missing := missing || 'index game_players_userId_endedAt_gameId_idx'::text;
  END IF;
  IF cardinality(missing) > 0 THEN
    RAISE EXCEPTION 'M7 preconditions missing (phase-07 plan 2.3; apply M3/M4/M5 first): %', array_to_string(missing, ', ');
  END IF;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "CoachContextKind" AS ENUM ('GAME', 'MISTAKE', 'POSITION', 'LESSON', 'GENERAL');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "CoachRole" AS ENUM ('USER', 'COACH');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "CoachMessageKind" AS ENUM ('CHIP', 'TYPED', 'WHATIF', 'EXPLAIN');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "CoachMessageStatus" AS ENUM ('STREAMING', 'COMPLETE', 'FALLBACK', 'FAILED', 'ABORTED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "coach_threads" (
    "id" BIGSERIAL NOT NULL,
    "referenceId" TEXT NOT NULL,
    "userId" BIGINT NOT NULL,
    "kind" "CoachContextKind" NOT NULL,
    "subjectKey" VARCHAR(64) NOT NULL,
    "gameId" BIGINT,
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coach_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "coach_messages" (
    "id" BIGSERIAL NOT NULL,
    "referenceId" TEXT NOT NULL,
    "threadId" BIGINT NOT NULL,
    "userId" BIGINT NOT NULL,
    "role" "CoachRole" NOT NULL,
    "kind" "CoachMessageKind" NOT NULL,
    "chipKey" VARCHAR(32),
    "ply" SMALLINT,
    "fen" VARCHAR(100),
    "whatIfUci" VARCHAR(5),
    "text" VARCHAR(2000),
    "sentences" JSONB,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "status" "CoachMessageStatus" NOT NULL DEFAULT 'COMPLETE',
    "fallback" JSONB,
    "annotations" JSONB,
    "clientId" UUID,
    "questionId" BIGINT,
    "promptVersion" SMALLINT,
    "toolRounds" SMALLINT,
    "regenerated" BOOLEAN NOT NULL DEFAULT false,
    "failedRules" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "model" VARCHAR(100),
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "cacheRead" INTEGER,
    "cacheWrite" INTEGER,
    "costMicroUsd" INTEGER,
    "latencyMs" INTEGER,
    "firstSentenceMs" INTEGER,
    "stopRequestedAt" TIMESTAMP(3),
    "rating" SMALLINT,
    "ratingReason" VARCHAR(16),
    "ratingNote" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coach_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "coach_usage_days" (
    "userId" BIGINT NOT NULL,
    "day" DATE NOT NULL,
    "questions" SMALLINT NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheReadTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0,
    "chatCostMicroUsd" INTEGER NOT NULL DEFAULT 0,
    "bgCostMicroUsd" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "coach_usage_days_pkey" PRIMARY KEY ("userId","day")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "coach_spend_days" (
    "day" DATE NOT NULL,
    "chatCostMicroUsd" BIGINT NOT NULL DEFAULT 0,
    "bgCostMicroUsd" BIGINT NOT NULL DEFAULT 0,
    "answers" INTEGER NOT NULL DEFAULT 0,
    "budgetMicroUsd" BIGINT,

    CONSTRAINT "coach_spend_days_pkey" PRIMARY KEY ("day")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "coach_threads_referenceId_key" ON "coach_threads"("referenceId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "coach_threads_userId_kind_subjectKey_key" ON "coach_threads"("userId", "kind", "subjectKey");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "coach_messages_referenceId_key" ON "coach_messages"("referenceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "coach_messages_threadId_createdAt_idx" ON "coach_messages"("threadId", "createdAt");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "coach_threads" ADD CONSTRAINT "coach_threads_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "coach_threads" ADD CONSTRAINT "coach_threads_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "games"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "coach_messages" ADD CONSTRAINT "coach_messages_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "coach_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "coach_usage_days" ADD CONSTRAINT "coach_usage_days_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ── Raw SQL Prisma does not model (plan 6.2; prisma/protected-indexes.txt) ──────────────────────────────────────────
-- One answer streaming per member (data-model §5.8): the CO-3/CO-4 placeholder insert fails with 23505 → 409
-- in_flight; the lazy sweep (STREAMING older than 90 s → FAILED) also uses it.
CREATE UNIQUE INDEX IF NOT EXISTS coach_messages_streaming_key
  ON coach_messages ("userId") WHERE status = 'STREAMING';
-- Idempotent ask (api-design §7.3 step 5): (userId, clientId), not (threadId, clientId): a new thread has no id yet.
-- Prisma cannot target a partial unique, so the insert is a $queryRaw tagged template with
-- ON CONFLICT ("userId", "clientId") WHERE "clientId" IS NOT NULL DO NOTHING.
CREATE UNIQUE INDEX IF NOT EXISTS coach_messages_user_client_key
  ON coach_messages ("userId", "clientId") WHERE "clientId" IS NOT NULL;
-- The ON DELETE CASCADE from games (game deletion, the P10/P13 purge) without a scan; general threads have no game.
CREATE INDEX IF NOT EXISTS coach_threads_game_idx
  ON coach_threads ("gameId") WHERE "gameId" IS NOT NULL;
-- The 180-day retention (HOUSEKEEPING, batches of 5,000): oldest rows first without a full scan.
CREATE INDEX IF NOT EXISTS coach_messages_created_brin
  ON coach_messages USING brin ("createdAt");
-- HOT updates: the usage counters change on every answer (the PK never does); one hot spend row per UTC day.
ALTER TABLE coach_usage_days SET (fillfactor = 80);
ALTER TABLE coach_spend_days SET (fillfactor = 70);
-- Answers are JSON arrays of up to 12 sentences.
ALTER TABLE coach_messages ALTER COLUMN sentences SET COMPRESSION lz4;
-- The web role's grants live in packages/db/scripts/roles/replay_app.p7.sql and the worker role's in
-- replay_worker.p7.sql (run per branch after the role exists), not here.
