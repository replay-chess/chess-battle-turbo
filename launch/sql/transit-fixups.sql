-- Transit fix-ups (phase-13 plan §8.4, D5; P13-D2). REVIEWED SQL for the LOCAL transit copy only.
--
-- When the drift check (plan §6.4; `pg-tools.ts drift --from old`) lists objects the 17-migration schema does not
-- have, the window's data-only restore into production (at migration 17) would fail: `pg_restore --data-only` writes
-- explicit column lists, and a column the target lacks stops the COPY. The full dump is then restored into a local
-- Docker "transit" Postgres 17 (`pg-tools.ts restore-full --to transit`), THIS file makes the transit schema equal to
-- migration 17, `pg-tools.ts drift --from transit` must report none, and the data-only dump is taken from the transit
-- copy (`pg-tools.ts dump-data --from transit`). The full original dump stays the archive. Only the transit copy is
-- touched (`run-sql --to transit` refuses any non-loopback host); production never runs this file.
--
-- Written in rehearsal 0 against the SYNTHETIC old database, whose drift is the shape a `prisma db push` leaves:
--   users."lastSeenAt" TIMESTAMP(3) + index users_lastSeenAt_idx (no migration created them; no code reads them).
-- The real drift is known only after the owner's read-only probe at T-21 d (launch/ASSUMPTIONS.md A-4): the owner
-- replaces the DRIFT section below with the objects the probe lists, reviews it, and re-runs rehearsal 0 before the
-- window. Nothing here is improvised in the window.
--
-- Idempotent: every statement checks the catalogue first, so a second run changes nothing. Output: `check_name|value`
-- rows (counts only, never row values) and a final `transit_matches_17|t`.

SET lock_timeout = '5s';
BEGIN;

CREATE TEMP TABLE transit_report (check_name text PRIMARY KEY, value text NOT NULL) ON COMMIT DROP;

-- ── DRIFT: users."lastSeenAt" (+ users_lastSeenAt_idx) ─────────────────────────────────────────────────────────
-- Worth keeping? It is an activity timestamp no product code reads; the new app records activity itself. Its
-- non-null count goes to the report (the value itself is not copied anywhere), then the column and index go.
DO $$
DECLARE n bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'lastSeenAt') THEN
    EXECUTE 'SELECT count(*) FROM public.users WHERE "lastSeenAt" IS NOT NULL' INTO n;
    INSERT INTO transit_report VALUES ('drift_users_lastSeenAt_nonnull', n::text);
    EXECUTE 'DROP INDEX IF EXISTS public."users_lastSeenAt_idx"';
    EXECUTE 'ALTER TABLE public.users DROP COLUMN "lastSeenAt"';
    INSERT INTO transit_report VALUES ('drift_users_lastSeenAt_dropped', 't');
  ELSE
    INSERT INTO transit_report VALUES ('drift_users_lastSeenAt_dropped', 'already');
  END IF;
END $$;

-- ── self-checks ──────────────────────────────────────────────────────────────────────────────────────────────────
INSERT INTO transit_report
SELECT 'no_users_lastSeenAt_column',
       CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns
                          WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'lastSeenAt') THEN 'f' ELSE 't' END;
INSERT INTO transit_report
SELECT 'no_users_lastSeenAt_index',
       CASE WHEN EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'users_lastSeenAt_idx') THEN 'f' ELSE 't' END;
INSERT INTO transit_report
SELECT 'baseline_history_rows', count(*)::text FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;

SELECT check_name, value FROM transit_report ORDER BY check_name;
SELECT 'transit_matches_17' AS check_name,
       CASE WHEN bool_and(value IN ('t', 'already')) FILTER (WHERE check_name LIKE 'no_%' OR check_name LIKE '%_dropped') THEN 't' ELSE 'f' END AS value
  FROM transit_report;

COMMIT;
