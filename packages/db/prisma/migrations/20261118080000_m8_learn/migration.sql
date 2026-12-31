-- M8 (Phase 8a, phase-08 plan 6.1-6.3): learn catalogue keys, legend practice columns, lessons and lesson progress.
--
-- Expand-only. Every new NOT NULL column has a constant default (metadata-only on PG 17), so the previous deployment
-- keeps inserting. All touched tables are under 10k rows, so no CONCURRENTLY is needed. The two explanation columns of
-- chess_positions and openings use ADD COLUMN IF NOT EXISTS (D8-7: the plan expected P3's M3 to create them; it did
-- not, so on every existing database they are created here). The two partial indexes at the end are hand-written
-- (Prisma does not model partial indexes) and are listed in packages/db/prisma/protected-indexes.txt.
-- SessionKind.OPENINGS is NOT here: it is its own migration (20261118080100_m8b_session_kind_openings).
-- Apply with `prisma migrate deploy` only (never `prisma db push`, never `migrate dev` on Neon).
SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "LessonStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED');

-- AlterTable
ALTER TABLE "chess_positions" ADD COLUMN     "availableFrom" TIMESTAMP(3),
ADD COLUMN     "blurb" VARCHAR(280),
ADD COLUMN     "defaultIncrementSec" SMALLINT,
ADD COLUMN     "defaultInitialSec" SMALLINT,
ADD COLUMN     "ecoCode" VARCHAR(3),
ADD COLUMN     "eventRound" VARCHAR(24),
ADD COLUMN IF NOT EXISTS "explanationUrl" VARCHAR(300),
ADD COLUMN IF NOT EXISTS "hasExplanation" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "heroSide" CHAR(1),
ADD COLUMN     "legendMateMove" SMALLINT,
ADD COLUMN     "legendMoveSan" VARCHAR(10),
ADD COLUMN     "legendMoveUci" VARCHAR(5),
ADD COLUMN     "legendNotes" JSONB,
ADD COLUMN     "openingName" VARCHAR(80),
ADD COLUMN     "practiceOrder" SMALLINT,
ADD COLUMN     "prefixSans" VARCHAR(2400),
ADD COLUMN     "slug" VARCHAR(80),
ADD COLUMN     "startPly" SMALLINT,
ADD COLUMN     "themes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "title" VARCHAR(80),
ADD COLUMN     "verifiedAt" TIMESTAMP(3),
ADD COLUMN     "verifiedById" BIGINT,
ADD COLUMN     "year" SMALLINT;

-- AlterTable
ALTER TABLE "games" ADD COLUMN     "seriesNo" SMALLINT NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "legends" ADD COLUMN     "bio" VARCHAR(700),
ADD COLUMN     "birthPlace" VARCHAR(60),
ADD COLUMN     "eraKey" VARCHAR(16),
ADD COLUMN     "portraitCredit" VARCHAR(160),
ADD COLUMN     "portraitLicence" VARCHAR(40),
ADD COLUMN     "portraitSource" VARCHAR(300),
ADD COLUMN     "slug" VARCHAR(80),
ADD COLUMN     "styleTag" VARCHAR(16),
ADD COLUMN     "themes" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "openings" ADD COLUMN     "drillLine" VARCHAR(240),
ADD COLUMN IF NOT EXISTS "explanationUrl" VARCHAR(300),
ADD COLUMN IF NOT EXISTS "hasExplanation" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "isMainline" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "moveNotes" JSONB,
ADD COLUMN     "popularity" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "slug" VARCHAR(100);

-- CreateTable
CREATE TABLE "lessons" (
    "id" BIGSERIAL NOT NULL,
    "referenceId" TEXT NOT NULL,
    "slug" VARCHAR(80) NOT NULL,
    "legendId" BIGINT NOT NULL,
    "chessPositionId" BIGINT,
    "legendOrder" SMALLINT NOT NULL,
    "pathOrder" SMALLINT,
    "title" VARCHAR(80) NOT NULL,
    "idea" VARCHAR(120) NOT NULL,
    "themes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "event" VARCHAR(80) NOT NULL,
    "year" SMALLINT NOT NULL,
    "whiteName" VARCHAR(40) NOT NULL,
    "blackName" VARCHAR(40) NOT NULL,
    "legendColor" CHAR(1) NOT NULL,
    "pgn" TEXT NOT NULL,
    "startPly" SMALLINT NOT NULL,
    "endPly" SMALLINT NOT NULL,
    "playItOutPly" SMALLINT,
    "intro" TEXT NOT NULL,
    "story" TEXT NOT NULL,
    "outro" TEXT NOT NULL,
    "audioUrl" VARCHAR(300),
    "alignmentUrl" VARCHAR(300),
    "durationSec" SMALLINT NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "contentVersion" SMALLINT NOT NULL DEFAULT 1,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lessons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lesson_steps" (
    "lessonId" BIGINT NOT NULL,
    "ply" SMALLINT NOT NULL,
    "san" VARCHAR(10) NOT NULL,
    "uci" VARCHAR(5) NOT NULL,
    "fenAfter" VARCHAR(100) NOT NULL,
    "narration" VARCHAR(600),
    "checkpoint" BOOLEAN NOT NULL DEFAULT false,
    "prompt" VARCHAR(300),
    "hint" VARCHAR(300),
    "correctText" VARCHAR(400),
    "badge" VARCHAR(32),
    "alsoAccept" VARCHAR(60),

    CONSTRAINT "lesson_steps_pkey" PRIMARY KEY ("lessonId","ply")
);

-- CreateTable
CREATE TABLE "lesson_progress" (
    "userId" BIGINT NOT NULL,
    "lessonId" BIGINT NOT NULL,
    "status" "LessonStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "lastPly" SMALLINT,
    "contentVersion" SMALLINT NOT NULL DEFAULT 1,
    "bestStars" SMALLINT NOT NULL DEFAULT 0,
    "lastStars" SMALLINT NOT NULL DEFAULT 0,
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "checkpoints" JSONB,
    "runId" UUID,
    "lastSeq" SMALLINT NOT NULL DEFAULT 0,
    "runCompletedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lesson_progress_pkey" PRIMARY KEY ("userId","lessonId")
);

-- CreateIndex
CREATE UNIQUE INDEX "lessons_referenceId_key" ON "lessons"("referenceId");

-- CreateIndex
CREATE UNIQUE INDEX "lessons_slug_key" ON "lessons"("slug");

-- CreateIndex
CREATE INDEX "lessons_isPublished_pathOrder_idx" ON "lessons"("isPublished", "pathOrder");

-- CreateIndex
CREATE UNIQUE INDEX "lessons_legendId_legendOrder_key" ON "lessons"("legendId", "legendOrder");

-- CreateIndex
CREATE UNIQUE INDEX "chess_positions_slug_key" ON "chess_positions"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "legends_slug_key" ON "legends"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "openings_slug_key" ON "openings"("slug");

-- AddForeignKey
ALTER TABLE "lessons" ADD CONSTRAINT "lessons_legendId_fkey" FOREIGN KEY ("legendId") REFERENCES "legends"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lessons" ADD CONSTRAINT "lessons_chessPositionId_fkey" FOREIGN KEY ("chessPositionId") REFERENCES "chess_positions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_steps" ADD CONSTRAINT "lesson_steps_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_progress" ADD CONSTRAINT "lesson_progress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_progress" ADD CONSTRAINT "lesson_progress_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Raw SQL (phase-08 plan 6.2): the legend-practice ordering and the featured ordering (both partial).
CREATE INDEX IF NOT EXISTS chess_positions_practice_idx
  ON chess_positions ("practiceOrder") WHERE "practiceOrder" IS NOT NULL AND "isActive";
CREATE INDEX IF NOT EXISTS chess_positions_featured_recent_idx
  ON chess_positions ("createdAt" DESC) WHERE featured AND "isActive";
