-- replay_realtime (the socket server) grants for M10 (phase-10 plan 7.4, 11.2; P2's role from
-- packages/db/sql/roles.sql). What the socket does with P10 data:
--   * user_blocks: SELECT. The matchmaker (src/queue/Matchmaker.ts) never pairs two members when either blocked the
--     other (the block cache's cold read on `queue:join`). No write: blocks are made and removed by the web;
--   * tournament_participants."displayName": already covered by roles.sql's table-level SELECT, UPDATE;
--   * presence (`presence:watch`, plan 7.4) is in memory with web-signed tickets, and (FIX-2, verify-2 N1) each watch
--     re-checks the targets in Postgres: users."visibility" (SELECT) and user_blocks both ways, so a block or a profile
--     gone private ends presence even when the in-memory revocation never ran (blocker offline, a restart);
-- The socket still never reads users.email, user_settings or any other P10 table.
--
-- Run it as the branch owner, after `prisma migrate deploy` (M10, 20261202100100_m10_account_area) and after
-- packages/db/sql/roles.sql and socket.p3.sql, on the Neon `dev` branch (project withered-cake-82837167) or a local/CI
-- Postgres; P13 repeats it on production. Never on the old project shy-morning-50748774:
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/socket.p10.sql
--
-- Guarded: without a replay_realtime role it changes nothing and says so. Idempotent.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.user_blocks') IS NOT NULL AND to_regclass('public.notifications_pending_idx') IS NOT NULL AS m10_applied \gset
\if :m10_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M10 is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_realtime') AS role_ready \gset
\if :role_ready

GRANT SELECT ("blockerId", "blockedId") ON user_blocks TO replay_realtime;   -- the matchmaker's block check
GRANT SELECT (visibility) ON users TO replay_realtime;                       -- the presence watch gate (FIX-2)

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'reads blocks for pairing exclusions, never writes them' AS check_name,
         has_column_privilege('replay_realtime', 'public.user_blocks', 'blockerId', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.user_blocks', 'blockedId', 'SELECT')
         AND NOT has_table_privilege('replay_realtime', 'public.user_blocks', 'INSERT')
         AND NOT has_table_privilege('replay_realtime', 'public.user_blocks', 'DELETE') AS ok
  UNION ALL
  SELECT 'reads profile visibility for the presence gate (FIX-2)',
         has_column_privilege('replay_realtime', 'public.users', 'visibility', 'SELECT')
         AND NOT has_column_privilege('replay_realtime', 'public.users', 'visibility', 'UPDATE')
  UNION ALL
  SELECT 'reads finished standings names (tournament_participants.displayName)',
         has_column_privilege('replay_realtime', 'public.tournament_participants', 'displayName', 'SELECT')
  UNION ALL
  SELECT 'no access to the other P10 tables, user_settings or users.email',
         NOT has_table_privilege('replay_realtime', 'public.notifications', 'SELECT')
         AND NOT has_table_privilege('replay_realtime', 'public.push_subscriptions', 'SELECT')
         AND NOT has_table_privilege('replay_realtime', 'public.account_deletions', 'SELECT')
         AND NOT has_table_privilege('replay_realtime', 'public.data_export_jobs', 'SELECT')
         AND NOT has_table_privilege('replay_realtime', 'public.user_settings', 'SELECT')
         AND NOT has_column_privilege('replay_realtime', 'public.users', 'email', 'SELECT')
  UNION ALL
  SELECT 'still no DELETE or TRUNCATE anywhere',
         NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
                        AND (has_table_privilege('replay_realtime', c.oid, 'DELETE')
                             OR has_table_privilege('replay_realtime', c.oid, 'TRUNCATE')))
) checks;

\else
  \echo 'replay_realtime does not exist on this database: nothing changed'
\endif
