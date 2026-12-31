-- M7b (Phase 7 review round 3): the background review text's own per-member budget (verify-3 B1/S3), and the import
-- purge takes the member's coach threads with their side of each game (verify-3 S4).
--
-- 1. coach_review_text_days (userId, UTC day): REVIEW_TEXT attempts that may call the model (`texts`, reserved
--    atomically by the worker before the call, under the per-day and per-month caps) and their model cost
--    (`costMicroUsd`, checked against the per-month cost cap). The chat cost cap (coach_usage_days) no longer sees
--    review text. UTC days, not the member's local day: a background budget the member never reads, and a zone change
--    cannot reopen a day. FK to users with ON DELETE CASCADE (account deletion); pruned after 400 days by HOUSEKEEPING.
--    fillfactor 80 (HOT updates of the day row). Grants: replay_worker.p7.sql (SELECT, INSERT, UPDATE, DELETE) and
--    replay_app.p7.sql (SELECT: the review page's lazy enqueue reads the budget).
-- 2. import_purge_bank (m5c), which both purge functions (import_purge_batch, import_purge_marked_batch) call over the
--    batch's games inside their transaction, first deletes the member's coach_threads on those games (messages cascade).
--    The body is m5c's with step 0 added; CREATE OR REPLACE keeps its REVOKE from PUBLIC (SECURITY INVOKER, so it runs as
--    the SECURITY DEFINER purges' owner). Lock order: after the member's game_players rows, before the bank rows; the
--    coach's end-of-stream transaction never locks games or game_players, so neither waits on the other in a cycle.
--
-- Expand-only: one new table, one function body. Apply with `prisma migrate deploy` only (never `prisma db push`, never
-- `prisma migrate dev` against Neon).

SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE IF NOT EXISTS "coach_review_text_days" (
    "userId" BIGINT NOT NULL,
    "day" DATE NOT NULL,
    "texts" SMALLINT NOT NULL DEFAULT 0,
    "costMicroUsd" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "coach_review_text_days_pkey" PRIMARY KEY ("userId","day")
);

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "coach_review_text_days" ADD CONSTRAINT "coach_review_text_days_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE coach_review_text_days SET (fillfactor = 80);

-- The import purge's bank step, with the coach threads first (S4).
CREATE OR REPLACE FUNCTION import_purge_bank(p_user bigint, p_games bigint[])
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  touched bigint[];
  gone bigint[];
BEGIN
  -- 0. M7b (S4): the member's coach threads on these games (their side of each is gone), with their messages through
  --    coach_messages_threadId_fkey. A game another member still holds survives the purge; the purged member's
  --    thread on it (their typed questions) must not, and must not come back on a re-import (the upsert key is
  --    userId, kind, subjectKey = the game ref). coach_threads_game_idx serves the gameId match.
  DELETE FROM coach_threads t
   WHERE t."gameId" = ANY (p_games) AND t."userId" = p_user
     AND NOT EXISTS (SELECT 1 FROM game_players gp WHERE gp."gameId" = t."gameId" AND gp."userId" = p_user);

  -- 1. The member's occurrences on these games (mistake_occurrences_pkey by gameId, mistakes_pkey).
  WITH occ AS (
    DELETE FROM mistake_occurrences mo
     USING mistakes m
     WHERE mo."gameId" = ANY (p_games) AND m.id = mo."mistakeId" AND m."userId" = p_user
       AND NOT EXISTS (SELECT 1 FROM game_players gp WHERE gp."gameId" = mo."gameId" AND gp."userId" = p_user)
    RETURNING mo."mistakeId"
  )
  SELECT COALESCE(array_agg(DISTINCT occ."mistakeId"), ARRAY[]::bigint[]) INTO touched FROM occ;
  IF cardinality(touched) = 0 THEN
    RETURN;
  END IF;

  -- 2. Their mistakes, in id order (an extraction of another game holding one waits here, or makes the purge wait).
  PERFORM 1 FROM mistakes m WHERE m.id = ANY (touched) ORDER BY m.id FOR UPDATE;

  -- 3. Seen in no other game: the mistake, its card, the card's attempts, the card's bankCount.
  SELECT COALESCE(array_agg(m.id), ARRAY[]::bigint[]) INTO gone
    FROM mistakes m
   WHERE m.id = ANY (touched) AND NOT EXISTS (SELECT 1 FROM mistake_occurrences o WHERE o."mistakeId" = m.id);
  IF cardinality(gone) > 0 THEN
    WITH dc AS (
      DELETE FROM training_cards c WHERE c."mistakeId" = ANY (gone) AND c."userId" = p_user
      RETURNING c.id, c.theme, c.deck
    ), da AS (
      DELETE FROM training_attempts a WHERE a."userId" = p_user AND a."cardId" IN (SELECT dc.id FROM dc)
    ), t AS (
      SELECT dc.theme, count(*)::int AS n FROM dc WHERE dc.deck = 'BANK' GROUP BY dc.theme
    )
    UPDATE theme_mastery tm SET "bankCount" = GREATEST(0, tm."bankCount" - t.n)
      FROM t
     WHERE tm."userId" = p_user AND tm.theme = t.theme;
    DELETE FROM mistakes m WHERE m.id = ANY (gone) AND m."userId" = p_user;
  END IF;

  -- 4. Still seen elsewhere: the occurrence count, and the last occurrence when it was one of these games.
  UPDATE mistakes m
     SET occurrences = (SELECT count(*) FROM mistake_occurrences o WHERE o."mistakeId" = m.id)::smallint,
         "updatedAt" = now()
   WHERE m.id = ANY (touched) AND m."userId" = p_user;
  UPDATE mistakes m
     SET "lastGameId" = l."gameId", "lastPly" = l.ply, "lastPlayedAt" = l."playedAt", "lastOpponentName" = l.opponent,
         "updatedAt" = now()
    FROM mistakes k
    CROSS JOIN LATERAL (
      SELECT o."gameId", o.ply, COALESCE(gp."endedAt", g."completedAt", k."lastPlayedAt") AS "playedAt",
             left(COALESCE(NULLIF(btrim(gp."opponentName"), ''), 'Opponent'), 40) AS opponent
        FROM mistake_occurrences o
        JOIN games g ON g.id = o."gameId"
        LEFT JOIN game_players gp ON gp."gameId" = o."gameId" AND gp."userId" = k."userId"
       WHERE o."mistakeId" = k.id
       ORDER BY 3 DESC, o."gameId" DESC, o.ply DESC
       LIMIT 1
    ) l
   WHERE m.id = k.id AND k.id = ANY (touched) AND k."userId" = p_user
     AND NOT EXISTS (SELECT 1 FROM mistake_occurrences o
                      WHERE o."gameId" = k."lastGameId" AND o.ply = k."lastPly" AND o."mistakeId" = k.id);
END
$fn$;

REVOKE ALL ON FUNCTION import_purge_bank(bigint, bigint[]) FROM PUBLIC;
