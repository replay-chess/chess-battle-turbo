-- replay_app (web) grants for M10 (phase-10 plan 6.1-6.4, 7.1). P1's scripts/db/replay-app-role.sql gives replay_app
-- DML on every table through ALTER DEFAULT PRIVILEGES FOR ROLE <owner>, so on a branch where the same owner ran both
-- that script and `prisma migrate deploy` this file only re-states and verifies what the web needs; the explicit grants
-- make the web work when the M10 tables were created by another role. What the web does with each table:
--   username_history    the rename (PATCH /api/me/username) inserts the old handle; the /@old redirect and the 90-day
--                       reservation read it
--   user_milestones     profile Milestones tab reads; account deletion cascades as the owner
--   user_blocks         block / unblock (POST, DELETE), the either-way block check, search exclusions
--   push_subscriptions  POST upsert by endpoint, DELETE one device, the test send's read
--   notifications       producers on the web (challenge, trial ending, payment failed) insert ON CONFLICT DO NOTHING;
--                       the signed click marks clickedAt; the dev notification hook reads
--   data_export_jobs    POST /api/me/export inserts (the 24 h limit reads the latest row), the download reads
--   email_budget_days   read by the dev/ops views only (the worker reserves); no write here
--   account_deletions   the deletion transaction inserts the outbox row; the INT purge routes update their steps
-- The new users / user_settings / tournament_participants columns are covered by the table-level grants of P1's script
-- (the profile edit, visibility, username and billing columns are written by the web).
-- Run it as the branch owner after `prisma migrate deploy` has applied M10 (20261202100100_m10_account_area), on the
-- Neon `dev` branch (project withered-cake-82837167) or a local/CI Postgres; never on shy-morning-50748774:
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/replay_app.p10.sql
--
-- Guarded: without a replay_app role it changes nothing and says so. Idempotent.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.username_history') IS NOT NULL AND to_regclass('public.account_deletions') IS NOT NULL
       AND to_regclass('public.notifications_pending_idx') IS NOT NULL AS m10_applied \gset
\if :m10_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M10 is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_app') AS role_ready \gset
\if :role_ready

GRANT SELECT, INSERT, UPDATE, DELETE ON username_history, user_blocks, push_subscriptions TO replay_app;
GRANT SELECT, INSERT, UPDATE ON user_milestones, notifications, data_export_jobs, account_deletions TO replay_app;
GRANT SELECT ON email_budget_days TO replay_app;
GRANT USAGE, SELECT ON SEQUENCE user_milestones_id_seq, push_subscriptions_id_seq, notifications_id_seq,
                                data_export_jobs_id_seq TO replay_app;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'renames: writes username_history and the users username columns' AS check_name,
         has_table_privilege('replay_app', 'public.username_history', 'SELECT, INSERT, DELETE')
         AND has_column_privilege('replay_app', 'public.users', 'usernameKey', 'SELECT, UPDATE')
         AND has_column_privilege('replay_app', 'public.users', 'usernameChangedAt', 'UPDATE') AS ok
  UNION ALL
  SELECT 'profile edit and visibility: displayName, bio, countryCode, avatar, visibility',
         has_column_privilege('replay_app', 'public.users', 'displayName', 'SELECT, UPDATE')
         AND has_column_privilege('replay_app', 'public.users', 'bio', 'UPDATE')
         AND has_column_privilege('replay_app', 'public.users', 'countryCode', 'UPDATE')
         AND has_column_privilege('replay_app', 'public.users', 'avatarKey', 'UPDATE')
         AND has_column_privilege('replay_app', 'public.users', 'visibility', 'UPDATE')
  UNION ALL
  SELECT 'membership: scheduled change and pause columns',
         has_column_privilege('replay_app', 'public.users', 'scheduledPlanKey', 'SELECT, UPDATE')
         AND has_column_privilege('replay_app', 'public.users', 'pausedFrom', 'SELECT, UPDATE')
         AND has_column_privilege('replay_app', 'public.users', 'pausedUntil', 'UPDATE')
         AND has_column_privilege('replay_app', 'public.users', 'lastPausedAt', 'UPDATE')
  UNION ALL
  SELECT 'billing order (FIX-2): last success time and the reconcile read stamp',
         has_column_privilege('replay_app', 'public.users', 'lastPaymentSucceededAt', 'SELECT, UPDATE')
         AND has_column_privilege('replay_app', 'public.users', 'billingCheckedAt', 'SELECT, UPDATE')
  UNION ALL
  SELECT 'blocks and push devices: read, add, remove',
         has_table_privilege('replay_app', 'public.user_blocks', 'SELECT, INSERT, DELETE')
         AND has_table_privilege('replay_app', 'public.push_subscriptions', 'SELECT, INSERT, UPDATE, DELETE')
         AND has_sequence_privilege('replay_app', 'public.push_subscriptions_id_seq', 'USAGE')
  UNION ALL
  SELECT 'producers and clicks: notifications insert and update; derived pushOptIns',
         has_table_privilege('replay_app', 'public.notifications', 'SELECT, INSERT, UPDATE')
         AND has_sequence_privilege('replay_app', 'public.notifications_id_seq', 'USAGE')
         AND has_column_privilege('replay_app', 'public.user_settings', 'pushOptIns', 'SELECT, INSERT, UPDATE')
  UNION ALL
  SELECT 'export requests, deletion outbox, milestones read',
         has_table_privilege('replay_app', 'public.data_export_jobs', 'SELECT, INSERT, UPDATE')
         AND has_table_privilege('replay_app', 'public.account_deletions', 'SELECT, INSERT, UPDATE')
         AND has_table_privilege('replay_app', 'public.user_milestones', 'SELECT')
  UNION ALL
  SELECT 'finished standings name snapshot (tournament_participants.displayName)',
         has_column_privilege('replay_app', 'public.tournament_participants', 'displayName', 'SELECT, UPDATE')
) checks;

\else
  \echo 'replay_app does not exist on this database: nothing changed'
\endif
