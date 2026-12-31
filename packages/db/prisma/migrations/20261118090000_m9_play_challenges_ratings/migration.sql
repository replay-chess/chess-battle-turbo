-- M9 (Phase 9): friend challenges, Glicko-2 game ratings per pool, synced preferences, and the indexes for the pair
-- farming cap and the position-share daily cap (phase-09 plan 6.1-6.5).
-- Generated with `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma
-- --shadow-database-url <local Docker Postgres 17> --script`, then hand-edited (the M5 pattern):
--   * a precondition guard first: every M2/M3/M4 object P9 reads, writes or indexes (plan 2.3) must exist, else the
--     migration fails loudly instead of patching another phase's schema;
--   * lock_timeout bounds the FK additions (SHARE ROW EXCLUSIVE on users / games for milliseconds) and the one index
--     built on an existing hot table, game_players_h2h_idx (plan 6.3: a plain CREATE INDEX, run with the socket
--     drained, P2 deploy order; past 500k game_players rows it moves to its own folder m9b_h2h_index, built
--     CONCURRENTLY by the owner and marked with `prisma migrate resolve --applied`);
--   * the script is re-runnable: every CREATE TYPE and ADD CONSTRAINT sits in a duplicate_object guard, tables and
--     indexes use IF NOT EXISTS;
--   * the raw SQL block at the end is what Prisma does not model (plan 6.3): four partial indexes and two fillfactor
--     settings. The index names are listed in prisma/protected-indexes.txt, so scripts/db/check-drift.ts ignores their
--     DROP INDEX lines.
-- Expand-only: 2 new enums (new types, so the two-release enum rule does not apply), 3 new tables, FKs from the new
-- tables only, 2 new indexes on existing tables (game_players, shares). No column is added to an existing table, nothing
-- is dropped or retyped; the rollback is "stop writing" (plan 14.3). matchmaking_queue is untouched (dropped by C2).
-- Role grants live in packages/db/scripts/roles/{socket,replay_worker,replay_app}.p9.sql (run per branch after this
-- migration), never here: the shadow and CI databases have no such roles (P3 6.4).
-- Apply with `prisma migrate deploy` only. Never `prisma db push` (it drops the partial indexes and the storage
-- settings) and never `prisma migrate dev` against Neon.

SET lock_timeout = '5s';

-- Preconditions (plan 2.3): fail loudly when M2/M3/M4 did not ship what P9 depends on.
DO $$
DECLARE
  missing text[] := ARRAY[]::text[];
  col record;
BEGIN
  FOR col IN
    SELECT * FROM (VALUES
      ('users', 'initialRating'), ('users', 'ratingBand'), ('users', 'gamesVersion'), ('games', 'mode'),
      ('games', 'rated'), ('games', 'timeClass'), ('games', 'whitePlayerId'), ('games', 'blackPlayerId'),
      ('games', 'startPly'), ('games', 'studySeconds'), ('games', 'phase'), ('games', 'phaseEndsAt'), ('games', 'meta'),
      ('games', 'whiteTimeMs'), ('games', 'whiteName'), ('games', 'whiteRating'), ('game_players', 'opponentUserId'),
      ('game_players', 'endedAt'), ('game_players', 'rated'), ('game_players', 'result'),
      ('game_players', 'ratingBefore'), ('game_players', 'ratingAfter'), ('game_players', 'ratingDelta'),
      ('shares', 'ownerId'), ('shares', 'kind'), ('shares', 'createdAt'), ('linked_accounts', 'ratings')
    ) AS t(tbl, name)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = current_schema() AND table_name = col.tbl AND column_name = col.name) THEN
      missing := missing || format('%s.%s', col.tbl, col.name);
    END IF;
  END LOOP;
  FOR col IN
    SELECT * FROM (VALUES ('TimeClass', 'BULLET'), ('TimeClass', 'BLITZ'), ('TimeClass', 'RAPID'),
                          ('GameMode', 'ONLINE'), ('GameMode', 'FRIEND'), ('LivePhase', 'WAITING'),
                          ('PlayerResult', 'ABORTED'), ('ShareKind', 'POSITION')) AS t(typ, val)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
                    WHERE t.typname = col.typ AND e.enumlabel = col.val) THEN
      missing := missing || format('enum %s.%s', col.typ, col.val);
    END IF;
  END LOOP;
  IF to_regclass('"games_referenceId_key"') IS NULL THEN
    missing := missing || 'index games_referenceId_key'::text;
  END IF;
  IF cardinality(missing) > 0 THEN
    RAISE EXCEPTION 'M9 preconditions missing (phase-09 plan 2.3; apply M2/M3/M4 first): %', array_to_string(missing, ', ');
  END IF;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "ChallengeStatus" AS ENUM ('OPEN', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'EXPIRED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "ChallengeStart" AS ENUM ('START', 'LEGEND', 'SHARED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "challenges" (
    "id" BIGSERIAL NOT NULL,
    "code" VARCHAR(10) NOT NULL,
    "creatorId" BIGINT NOT NULL,
    "startFrom" "ChallengeStart" NOT NULL,
    "chessPositionId" BIGINT,
    "shareId" BIGINT,
    "startFen" TEXT NOT NULL,
    "initialSeconds" INTEGER NOT NULL,
    "incrementSeconds" INTEGER NOT NULL,
    "creatorColor" VARCHAR(6) NOT NULL,
    "rated" BOOLEAN NOT NULL DEFAULT false,
    "status" "ChallengeStatus" NOT NULL DEFAULT 'OPEN',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedById" BIGINT,
    "acceptedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "gameId" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "player_ratings" (
    "userId" BIGINT NOT NULL,
    "pool" "TimeClass" NOT NULL,
    "rating" REAL NOT NULL DEFAULT 1500,
    "rd" REAL NOT NULL DEFAULT 350,
    "volatility" REAL NOT NULL DEFAULT 0.06,
    "games" INTEGER NOT NULL DEFAULT 0,
    "peak" SMALLINT,
    "peakAt" TIMESTAMP(3),
    "seededFrom" VARCHAR(12),
    "seedRating" REAL,
    "seedRd" REAL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "player_ratings_pkey" PRIMARY KEY ("userId","pool")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "user_settings" (
    "userId" BIGINT NOT NULL,
    "prefs" JSONB NOT NULL DEFAULT '{}',
    "prefsVersion" INTEGER NOT NULL DEFAULT 0,
    "reminderUtcMinute" SMALLINT,
    "quietStartUtcMinute" SMALLINT,
    "quietEndUtcMinute" SMALLINT,
    "emailOptIns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "consent" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_settings_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "challenges_code_key" ON "challenges"("code");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "challenges_gameId_key" ON "challenges"("gameId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "challenges_creatorId_status_idx" ON "challenges"("creatorId", "status");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "challenges" ADD CONSTRAINT "challenges_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "challenges" ADD CONSTRAINT "challenges_acceptedById_fkey" FOREIGN KEY ("acceptedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "challenges" ADD CONSTRAINT "challenges_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "games"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "player_ratings" ADD CONSTRAINT "player_ratings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ── Raw SQL Prisma does not model (plan 6.3, 6.4; prisma/protected-indexes.txt) ─────────────────────────────────────
-- Daily expiry sweep and "is this link still open" checks on the small OPEN set (worker HOUSEKEEPING slice
-- `challenges`: UPDATE … SET status = 'EXPIRED' WHERE status = 'OPEN' AND "expiresAt" < (now() AT TIME ZONE 'UTC')).
CREATE INDEX IF NOT EXISTS challenges_open_idx ON challenges ("expiresAt") WHERE status = 'OPEN';
-- data-model §5.2: the reminder planner arrives in P10; the index is cheap and avoids a later migration.
CREATE INDEX IF NOT EXISTS user_settings_reminder_idx ON user_settings ("reminderUtcMinute") WHERE "reminderUtcMinute" IS NOT NULL;
-- Pair farming cap (plan 8.5): rated, finished games of one pair in the last 24 h (createMatchedGame's cap CTE and the
-- challenge accept). Not created by M2 (consistency fix 9.3).
CREATE INDEX IF NOT EXISTS game_players_h2h_idx ON game_players ("userId", "opponentUserId", "endedAt" DESC)
  WHERE "opponentUserId" IS NOT NULL;
-- SP-1 durable daily cap (plan 7.1) and the ownerId SET NULL on account deletion (all kinds).
CREATE INDEX IF NOT EXISTS shares_owner_created_idx ON shares ("ownerId", "createdAt" DESC) WHERE "ownerId" IS NOT NULL;
-- HOT updates: a prefs PATCH and a rating update change no indexed column.
ALTER TABLE user_settings SET (fillfactor = 80);
ALTER TABLE player_ratings SET (fillfactor = 90);
