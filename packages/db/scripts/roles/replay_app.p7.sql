-- replay_app (web) grants for M7 (phase-07 plan 6.1-6.3, 7.2, 8.9, 9.2): the coach routes CO-1…CO-9. P1's
-- scripts/db/replay-app-role.sql gives replay_app DML on every table through ALTER DEFAULT PRIVILEGES FOR ROLE <owner>,
-- so on a branch where the same owner ran both that script and `prisma migrate deploy` this file only re-states and
-- verifies what the web needs; the explicit grants make the web work when the M7 tables were created by another role.
-- Run it as the branch owner after `prisma migrate deploy` has applied M7 (20261118070000_m7_coach) and M7b, on the Neon `dev`
-- branch or a local/CI Postgres (P13 repeats it on production); never on the old project shy-morning-50748774:
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/replay_app.p7.sql
--
-- Guarded: without a replay_app role it changes nothing and says so. Idempotent. The web owns the conversation, so it
-- has full DML on the two conversation tables and writes the meters:
--   coach_threads     CO-1/CO-3 upsert (ON CONFLICT ("userId",kind,"subjectKey") DO UPDATE "lastMessageAt"), CO-2 reads;
--                     DELETE for the member's own thread removal (account deletion cascades as the table owner)
--   coach_messages    CO-3/CO-4 placeholder insert (the partial uniques), mid-stream sentence updates, the lazy
--                     STREAMING sweep, CO-5 reads, CO-7 rating, CO-9 "stopRequestedAt"; DELETE as for threads
--   coach_usage_days  the per-member fair-use meter: CO-1/CO-3 reads, the end-of-stream charge upsert (plan 8.9)
--   coach_spend_days  the global breaker: the 60 s cached read and the chat-cost upsert in the same transaction
--   coach_review_text_days (M7b)  SELECT only: the review page's lazy REVIEW_TEXT enqueue reads the member's
--                     background budget (the worker writes it)
-- No DELETE on the two meters: the 400-day prune is the worker's HOUSEKEEPING (replay_worker.p7.sql).

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.coach_threads') IS NOT NULL AND to_regclass('public.coach_messages') IS NOT NULL
       AND to_regclass('public.coach_usage_days') IS NOT NULL AND to_regclass('public.coach_spend_days') IS NOT NULL
       AND to_regclass('public.coach_review_text_days') IS NOT NULL AS m7_applied \gset
\if :m7_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M7/M7b are not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_app') AS role_ready \gset
\if :role_ready

GRANT SELECT, INSERT, UPDATE, DELETE ON coach_threads, coach_messages TO replay_app;
GRANT USAGE, SELECT ON SEQUENCE coach_threads_id_seq, coach_messages_id_seq TO replay_app;
GRANT SELECT, INSERT, UPDATE ON coach_usage_days, coach_spend_days TO replay_app;
GRANT SELECT ON coach_review_text_days TO replay_app;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'owns the conversation: threads and messages (DML, sequences)' AS check_name,
         has_table_privilege('replay_app', 'public.coach_threads', 'SELECT, INSERT, UPDATE, DELETE')
         AND has_table_privilege('replay_app', 'public.coach_messages', 'SELECT, INSERT, UPDATE, DELETE')
         AND has_sequence_privilege('replay_app', 'public.coach_threads_id_seq', 'USAGE')
         AND has_sequence_privilege('replay_app', 'public.coach_messages_id_seq', 'USAGE') AS ok
  UNION ALL
  SELECT 'meters the member and the day (usage and spend upserts); reads the review-text budget (M7b)',
         has_table_privilege('replay_app', 'public.coach_usage_days', 'SELECT, INSERT, UPDATE')
         AND has_table_privilege('replay_app', 'public.coach_spend_days', 'SELECT, INSERT, UPDATE')
         AND has_table_privilege('replay_app', 'public.coach_review_text_days', 'SELECT')
  UNION ALL
  SELECT 'reads the review, the analysis and the member zone the context needs (P3/P4 grants)',
         has_table_privilege('replay_app', 'public.player_reviews', 'SELECT')
         AND has_table_privilege('replay_app', 'public.game_analyses', 'SELECT')
         AND has_column_privilege('replay_app', 'public.users', 'timeZone', 'SELECT')
) checks;

\else
  \echo 'replay_app does not exist on this database: nothing changed'
\endif
