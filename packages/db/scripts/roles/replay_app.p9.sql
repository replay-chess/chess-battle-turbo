-- replay_app (web) grants for M9 (phase-09 plan 6.3, 7.1-7.5). P1's scripts/db/replay-app-role.sql gives replay_app
-- DML on every table through ALTER DEFAULT PRIVILEGES FOR ROLE <owner>, so on a branch where the same owner ran both
-- that script and `prisma migrate deploy` this file only re-states and verifies what the web needs; the explicit grants
-- make the web work when the M9 tables were created by another role. What the web does with each table:
--   challenges      CHL-1 creates (and auto-cancels the 6th open link), CHL-3 accepts, CHL-4 declines, CHL-5 cancels;
--                   the expiry prune is the worker's (replay_worker.p9.sql), so no DELETE here
--   player_ratings  the viewer LATERAL, seedPlayerRatings (link and onboarding level: INSERT … ON CONFLICT DO NOTHING),
--                   the public challenge projection, the backfill and the recompute tool (UPDATE)
--   user_settings   ME-3a reads, ME-3b upserts (prefsVersion + 1)
-- Run it as the branch owner after `prisma migrate deploy` has applied M9 (20261118090000_m9_play_challenges_ratings),
-- on the Neon `dev` branch (project withered-cake-82837167) or a local/CI Postgres; never on shy-morning-50748774:
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/replay_app.p9.sql
--
-- Guarded: without a replay_app role it changes nothing and says so. Idempotent.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.challenges') IS NOT NULL AND to_regclass('public.player_ratings') IS NOT NULL
       AND to_regclass('public.user_settings') IS NOT NULL AS m9_applied \gset
\if :m9_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M9 is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_app') AS role_ready \gset
\if :role_ready

GRANT SELECT, INSERT, UPDATE ON challenges, player_ratings, user_settings TO replay_app;
GRANT USAGE, SELECT ON SEQUENCE challenges_id_seq TO replay_app;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'creates, accepts, declines and cancels challenges' AS check_name,
         has_table_privilege('replay_app', 'public.challenges', 'SELECT, INSERT, UPDATE')
         AND has_sequence_privilege('replay_app', 'public.challenges_id_seq', 'USAGE') AS ok
  UNION ALL
  SELECT 'reads and seeds ratings', has_table_privilege('replay_app', 'public.player_ratings', 'SELECT, INSERT, UPDATE')
  UNION ALL
  SELECT 'reads and upserts preferences', has_table_privilege('replay_app', 'public.user_settings', 'SELECT, INSERT, UPDATE')
) checks;

\else
  \echo 'replay_app does not exist on this database: nothing changed'
\endif
