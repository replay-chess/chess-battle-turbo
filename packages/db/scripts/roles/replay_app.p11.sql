-- replay_app (web) grants for M11 (phase-11 plan 6.1-6.3, 7.3). P1's scripts/db/replay-app-role.sql gives replay_app DML
-- on every table through ALTER DEFAULT PRIVILEGES FOR ROLE <owner>, so on a branch where the same owner ran both that
-- script and `prisma migrate deploy` this file only re-states and verifies what the web needs; the explicit grants make
-- the web work when the M11 tables were created by another role. Run it as the branch owner after
-- `prisma migrate deploy` has applied M11 (20261119110000_m11_consent_support), on the Neon `dev` branch or a local/CI
-- Postgres; never on the old project shy-morning-50748774:
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/replay_app.p11.sql
--
-- Guarded: without a replay_app role it changes nothing and says so. Idempotent. What the web does:
--   consent_records   PUT /api/consent inserts the proof row; the P9 stored-choice adapter reads the newest row of a
--                     signed-in user; the daily cron prunes rows older than 24 months; the P10 account deletion sets
--                     "userId" = NULL
--   support_requests  POST /api/contact counts the last hour (durable limits) and inserts; its after() and the daily
--                     cron retry update status / attempts / "emailId" / "sentAt"; the cron prunes after 180 days

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.consent_records') IS NOT NULL AND to_regclass('public.support_requests') IS NOT NULL AS m11_applied \gset
\if :m11_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M11 is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_app') AS role_ready \gset
\if :role_ready

GRANT SELECT, INSERT, DELETE ON consent_records TO replay_app;
GRANT UPDATE ("userId") ON consent_records TO replay_app;
GRANT USAGE, SELECT ON SEQUENCE consent_records_id_seq TO replay_app;
GRANT SELECT, INSERT, DELETE ON support_requests TO replay_app;
GRANT UPDATE (status, attempts, "emailId", "lastError", "sentAt") ON support_requests TO replay_app;
GRANT USAGE, SELECT ON SEQUENCE support_requests_id_seq TO replay_app;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'records consent and reads the newest choice' AS check_name,
         has_table_privilege('replay_app', 'public.consent_records', 'SELECT, INSERT, DELETE')
         AND has_column_privilege('replay_app', 'public.consent_records', 'userId', 'UPDATE')
         AND has_sequence_privilege('replay_app', 'public.consent_records_id_seq', 'USAGE') AS ok
  UNION ALL
  SELECT 'stores, sends and prunes contact messages',
         has_table_privilege('replay_app', 'public.support_requests', 'SELECT, INSERT, DELETE')
         AND has_column_privilege('replay_app', 'public.support_requests', 'status', 'UPDATE')
         AND has_column_privilege('replay_app', 'public.support_requests', 'attempts', 'UPDATE')
         AND has_column_privilege('replay_app', 'public.support_requests', 'emailId', 'UPDATE')
         AND has_column_privilege('replay_app', 'public.support_requests', 'lastError', 'UPDATE')
         AND has_column_privilege('replay_app', 'public.support_requests', 'sentAt', 'UPDATE')
         AND has_sequence_privilege('replay_app', 'public.support_requests_id_seq', 'USAGE')
) checks;

\else
  \echo 'replay_app does not exist on this database: nothing changed'
\endif
