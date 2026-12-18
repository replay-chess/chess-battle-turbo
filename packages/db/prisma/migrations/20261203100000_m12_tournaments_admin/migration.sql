SET lock_timeout = '5s';
-- M12 (Phase 12): tournaments (arena engine) and the admin console (phase-12 plan 6.1-6.5).
-- Generated with `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma
-- --shadow-database-url <local Docker Postgres 17> --script`, then hand-edited (the M5/M9/M10 pattern):
--   * expand-only, nothing is removed: two new enums, new nullable or constant-default columns (metadata-only ADD COLUMN,
--     no table rewrite, legacy writers keep inserting), one new table, its indexes and FKs. The diff's
--     statement removing the index coach_messages_created_brin is left out: that index is P7's hand-written one
--     (protected-indexes.txt);
--   * re-runnable: every CREATE TYPE and ADD CONSTRAINT sits in a duplicate_object guard, columns, tables and indexes
--     use IF NOT EXISTS;
--   * the plan's shared columns (tournament_participants."displayName", legends."portraitSource" / "portraitLicence")
--     are NOT here: P10 (M10) and P8 (M8) already created them (interface check §0);
--   * tournaments."hostUserId" gets its FK NOT VALID (no scan under the lock); 20261203100100_m12v_validate_tournament_host_fk
--     validates it (DM §11.1 rule 3);
--   * the raw SQL of plan 6.2 (partial indexes Prisma does not model) comes last; every hand-written index name is in
--     prisma/protected-indexes.txt so scripts/db/check-drift.ts never reads it as drift.
-- Both enums are new types (no ADD VALUE on an existing type): INVITE, DRAFT and ARCHIVED are written only by the
-- admin-v3 routes, turned on after the deploy that ships the new client (plan 6.5, CF §9 two-release rule).
-- Role grants for the socket (replay_realtime): packages/db/scripts/roles/socket.p12.sql. replay_app's default
-- privileges cover tournament_positions.
-- Apply with `prisma migrate deploy` only (never `prisma db push`, never `migrate dev` on Neon).

-- CreateEnum
DO $$ BEGIN CREATE TYPE "TournamentVisibility" AS ENUM ('PUBLIC', 'INVITE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN CREATE TYPE "PositionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AlterTable: the admin position lifecycle (every existing row reads as PUBLISHED)
ALTER TABLE "chess_positions" ADD COLUMN IF NOT EXISTS "status" "PositionStatus" NOT NULL DEFAULT 'PUBLISHED';

-- AlterTable: per-side arena points (D12-1; written by the scoring clause of the finish statement)
ALTER TABLE "game_players" ADD COLUMN IF NOT EXISTS "tournamentFire" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "tournamentPoints" SMALLINT;

-- AlterTable: the position slot a tournament game was paired on
ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "tournamentPositionOrder" SMALLINT;

-- AlterTable: arena standings fields (DM §5.9, plus joinOrder)
ALTER TABLE "tournament_participants" ADD COLUMN IF NOT EXISTS "blackCount" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "finalRank" SMALLINT,
ADD COLUMN IF NOT EXISTS "fire" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "joinOrder" SMALLINT,
ADD COLUMN IF NOT EXISTS "lastOpponentId" BIGINT,
ADD COLUMN IF NOT EXISTS "ratingAtJoin" SMALLINT,
ADD COLUMN IF NOT EXISTS "score" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "streak" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "whiteCount" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "withdrawnAt" TIMESTAMP(3);

-- AlterTable: the arena engine columns (slug, inviteCode and joinOrder stay nullable until B7; contract C12)
ALTER TABLE "tournaments" ADD COLUMN IF NOT EXISTS "cancelledReason" VARCHAR(200),
ADD COLUMN IF NOT EXISTS "finalStandings" JSONB,
ADD COLUMN IF NOT EXISTS "finalizedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "hostUserId" BIGINT,
ADD COLUMN IF NOT EXISTS "inviteCode" VARCHAR(24),
ADD COLUMN IF NOT EXISTS "joinSeq" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "lateJoinUntil" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "lobbyOpensAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "participantCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "scoring" JSONB NOT NULL DEFAULT '{"v":1,"win":2,"draw":1,"fire":true,"earlyDrawPly":20}',
ADD COLUMN IF NOT EXISTS "slug" VARCHAR(80),
ADD COLUMN IF NOT EXISTS "standingsVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "startDelays" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "visibility" "TournamentVisibility" NOT NULL DEFAULT 'PUBLIC';

-- CreateTable: position rotation (one position per time slice, Q26)
CREATE TABLE IF NOT EXISTS "tournament_positions" (
    "tournamentId" BIGINT NOT NULL,
    "order" SMALLINT NOT NULL,
    "chessPositionId" BIGINT,
    "fen" TEXT NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "note" VARCHAR(200),

    CONSTRAINT "tournament_positions_pkey" PRIMARY KEY ("tournamentId","order")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "chess_positions_status_idx" ON "chess_positions"("status");

-- CreateIndex: the D12-13 ranking order (score DESC, gamesPlayed, joinOrder)
CREATE INDEX IF NOT EXISTS "tournament_participants_rank_idx" ON "tournament_participants"("tournamentId", "score" DESC, "gamesPlayed", "joinOrder");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "tournaments_slug_key" ON "tournaments"("slug");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "tournaments_inviteCode_key" ON "tournaments"("inviteCode");

-- CreateIndex: TOU-1 live and upcoming tabs
CREATE INDEX IF NOT EXISTS "tournaments_visibility_status_scheduledStartAt_idx" ON "tournaments"("visibility", "status", "scheduledStartAt");

-- AddForeignKey: the host FK is added NOT VALID here and validated in m12v (DM §11.1 rule 3)
DO $$ BEGIN
  ALTER TABLE "tournaments" ADD CONSTRAINT "tournaments_hostUserId_fkey" FOREIGN KEY ("hostUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey (new, empty table: validated at once)
DO $$ BEGIN
  ALTER TABLE "tournament_positions" ADD CONSTRAINT "tournament_positions_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "tournaments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "tournament_positions" ADD CONSTRAINT "tournament_positions_chessPositionId_fkey" FOREIGN KEY ("chessPositionId") REFERENCES "chess_positions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── Hand-written SQL (plan 6.2): partial indexes Prisma cannot model (DM §5.9). All three names are in
-- prisma/protected-indexes.txt.

-- The live set of an arena: snapshot liveGames + top-board hint, TOU-7 in_game, the INT-10 double-booking check
CREATE INDEX IF NOT EXISTS games_tournament_live_idx
  ON games ("tournamentId") WHERE status = 'IN_PROGRESS';

-- A member's games in one arena (TOU-11m "Your games", the P3 archive ?tournament= filter)
CREATE INDEX IF NOT EXISTS game_players_tournament_idx
  ON game_players ("tournamentId", "userId") WHERE "tournamentId" IS NOT NULL;

-- Finished tab keyset: ORDER BY "completedAt" DESC, id DESC
CREATE INDEX IF NOT EXISTS tournaments_finished_idx
  ON tournaments ("completedAt" DESC, id DESC) WHERE status = 'COMPLETED';
