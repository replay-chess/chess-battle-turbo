-- replay_worker grants for M9 (phase-09 plan 6.3, 7.8): the `challenges` slice of the daily HOUSEKEEPING job
-- (apps/analysis-worker/src/scheduler/recurring/challenges.ts):
--   challenges.expire  UPDATE challenges SET status = 'EXPIRED'
--                       WHERE status = 'OPEN' AND "expiresAt" < (now() AT TIME ZONE 'UTC')        (challenges_open_idx)
--   challenges.prune   DELETE FROM challenges WHERE status IN ('EXPIRED','DECLINED','CANCELLED')
--                       AND "createdAt" < (now() AT TIME ZONE 'UTC') - interval '30 days'           (data-model P14)
-- Least privilege, as P3/P4/P5's files: SELECT only on the four columns those statements read (id for RETURNING and
-- the counts), UPDATE only on status, DELETE on the table. Never the code, the creator, the start position or the
-- game link; no access to player_ratings or user_settings.
--
-- Run it after replay_worker.sql (which creates the role) and after `prisma migrate deploy` has applied M9
-- (20261118090000_m9_play_challenges_ratings), on the Neon `dev` branch (project withered-cake-82837167) or a local/CI
-- Postgres; P13 repeats it on production. Never on shy-morning-50748774.
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/replay_worker.p9.sql
--
-- Guarded: without a replay_worker role it changes nothing and says so. Idempotent.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.challenges') IS NOT NULL AND to_regclass('public.challenges_open_idx') IS NOT NULL AS m9_applied \gset
\if :m9_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M9 is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_worker') AS role_ready \gset
\if :role_ready

GRANT SELECT (id, status, "expiresAt", "createdAt") ON challenges TO replay_worker;
GRANT UPDATE (status) ON challenges TO replay_worker;
GRANT DELETE ON challenges TO replay_worker;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'expires open links: reads status and expiresAt, updates status only' AS check_name,
         has_column_privilege('replay_worker', 'public.challenges', 'status', 'SELECT, UPDATE')
         AND has_column_privilege('replay_worker', 'public.challenges', 'expiresAt', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.challenges', 'id', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.challenges', 'expiresAt', 'UPDATE')
         AND NOT has_column_privilege('replay_worker', 'public.challenges', 'gameId', 'UPDATE') AS ok
  UNION ALL
  SELECT 'prunes closed links after 30 days (DELETE, reads createdAt)',
         has_table_privilege('replay_worker', 'public.challenges', 'DELETE')
         AND has_column_privilege('replay_worker', 'public.challenges', 'createdAt', 'SELECT')
  UNION ALL
  SELECT 'never reads a link''s code, creator or start position; never inserts',
         NOT has_column_privilege('replay_worker', 'public.challenges', 'code', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.challenges', 'creatorId', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.challenges', 'startFen', 'SELECT')
         AND NOT has_table_privilege('replay_worker', 'public.challenges', 'INSERT')
  UNION ALL
  SELECT 'no access to player_ratings or user_settings',
         NOT has_table_privilege('replay_worker', 'public.player_ratings', 'SELECT')
         AND NOT has_table_privilege('replay_worker', 'public.player_ratings', 'UPDATE')
         AND NOT has_table_privilege('replay_worker', 'public.user_settings', 'SELECT')
) checks;

\else
  \echo 'replay_worker does not exist on this database: nothing changed'
\endif
