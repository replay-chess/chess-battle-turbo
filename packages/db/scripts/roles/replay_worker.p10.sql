-- replay_worker grants for M10 (phase-10 plan 7.8, 8.9, 8.11-8.13): the account and notification jobs and the P10
-- planner slices of the daily HOUSEKEEPING job, all on the I/O lane:
--   MILESTONES_EVALUATE   reads the member's games, ratings, training days and finished standings; upserts
--                         user_milestones (ON CONFLICT ("userId", kind, key))
--   NOTIFY_DISPATCH       claims due notifications (notifications_pending_idx, SKIP LOCKED), sends to the member's push
--                         devices (404/410 → DELETE, 5 failures → disabledAt) and email (reserves email_budget_days);
--                         the address comes from notification_recipient_email(id) (M10, SECURITY DEFINER), never from
--                         users.email, which this role still cannot read
--   NOTIFY_REMINDERS /    read user_settings' derived columns and opt-ins and the member's zone, insert
--   NOTIFY_WEEKLY         notifications ON CONFLICT ("dedupeKey") DO NOTHING
--   EXPORT_BUILD          reads the member's own rows (profile columns included) and moves data_export_jobs through
--                         RUNNING → READY | FAILED
--   ACCOUNT_PURGE         the deletion outbox's step machine (account_deletions steps, completedAt, nulling the ids)
--   R2_SWEEP              data_export_jobs READY → EXPIRED; the orphaned-avatar check reads users."avatarKey"
--   p10-dst slice         rewrites the three derived minute columns of user_settings when a zone's offset changes
--   p10-housekeeping      deletes notifications and username_history older than 90 days, email_budget_days after 60
-- Least privilege, as the earlier files: column grants on users and user_settings (so P9's "no table-level access to
-- user_settings" check stays true), never an INSERT on data_export_jobs or account_deletions (the web creates them),
-- no UPDATE on any users column, no access to user_blocks.
--
-- Run it after replay_worker.sql (which creates the role) and after `prisma migrate deploy` has applied M10
-- (20261202100100_m10_account_area), on the Neon `dev` branch (project withered-cake-82837167) or a local/CI Postgres;
-- P13 repeats it on production. Never on shy-morning-50748774.
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/replay_worker.p10.sql
--
-- Guarded: without a replay_worker role it changes nothing and says so. Idempotent.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.notifications') IS NOT NULL AND to_regclass('public.notifications_pending_idx') IS NOT NULL
       AND to_regclass('public.account_deletions') IS NOT NULL AS m10_applied \gset
\if :m10_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M10 is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_worker') AS role_ready \gset
\if :role_ready

-- The member's identity, zone and own profile columns (export); never email, never an UPDATE.
GRANT SELECT ("isActive", "createdAt", username, "usernameKey", "displayName", bio, "countryCode", "avatarUrl",
              "avatarKey", visibility, "pausedFrom", "pausedUntil") ON users TO replay_worker;
GRANT SELECT ("userId", prefs, "prefsVersion", "reminderUtcMinute", "quietStartUtcMinute", "quietEndUtcMinute",
              "emailOptIns", "pushOptIns") ON user_settings TO replay_worker;
GRANT UPDATE ("reminderUtcMinute", "quietStartUtcMinute", "quietEndUtcMinute", "updatedAt") ON user_settings TO replay_worker;
-- Milestone inputs: ratings (peaks) and finished standings (the podium adapter until P12's finalRank).
GRANT SELECT ("userId", pool, rating, games, peak, "peakAt") ON player_ratings TO replay_worker;
GRANT SELECT ("tournamentId", "userId", points, wins, "displayName") ON tournament_participants TO replay_worker;
GRANT SELECT (id, status, "completedAt") ON tournaments TO replay_worker;
-- The P10 tables.
GRANT SELECT, INSERT, UPDATE ON user_milestones TO replay_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON notifications, email_budget_days TO replay_worker;
GRANT SELECT, UPDATE, DELETE ON push_subscriptions TO replay_worker;
GRANT SELECT, UPDATE ON data_export_jobs, account_deletions TO replay_worker;
GRANT SELECT ("oldKey", "changedAt") ON username_history TO replay_worker;
GRANT DELETE ON username_history TO replay_worker;
GRANT USAGE, SELECT ON SEQUENCE user_milestones_id_seq, notifications_id_seq TO replay_worker;
GRANT EXECUTE ON FUNCTION notification_recipient_email(bigint) TO replay_worker;
-- P10-WP3A: TRIAL_ENDING's send-time re-read (the plan charged at the trial end), the podium milestone's tournament
-- name and key, the legend milestones' legend slug, and the weekly digest's "mistakes fixed" (bank grades of the week).
GRANT SELECT ("planInterval", "scheduledPlanKey") ON users TO replay_worker;
GRANT SELECT ("referenceId", name, "updatedAt") ON tournaments TO replay_worker;
GRANT SELECT (slug) ON legends TO replay_worker;
GRANT SELECT ("userId", deck, grade, "reviewedAt") ON training_attempts TO replay_worker;
-- P10-WP5: EXPORT_BUILD's archive (phase-10 plan §8.13, §11.3): the membership summary of profile.json (plan, status,
-- dates; never a provider id or card data), the review log of training-history.json and the Mistake Bank's last
-- results (attempt id, card, kind, theme, solved). coach.json's threads and messages are NOT column grants (P7 keeps the
-- worker away from the coach text, m7.int): they come through export_coach_threads(), SECURITY DEFINER, one member and
-- only while that member's export is RUNNING (migration 20261202100400_m10_export_coach_threads; INTEGRATE-3).
GRANT SELECT (plan, "subscriptionStatus", "currentPeriodEnd", "cancelAtPeriodEnd", "trialEndsAt", "membershipEndedAt") ON users TO replay_worker;
GRANT SELECT (id, "cardId", kind, theme, solved) ON training_attempts TO replay_worker;
SELECT to_regprocedure('public.export_coach_threads(bigint,bigint,integer)') IS NOT NULL AS export_fn \gset
\if :export_fn
GRANT EXECUTE ON FUNCTION export_coach_threads(bigint, bigint, integer) TO replay_worker;
REVOKE ALL ON FUNCTION export_coach_threads(bigint, bigint, integer) FROM PUBLIC;
\endif
REVOKE ALL ON FUNCTION notification_recipient_email(bigint) FROM PUBLIC;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'milestones: reads ratings and finished standings, upserts user_milestones' AS check_name,
         has_table_privilege('replay_worker', 'public.user_milestones', 'SELECT, INSERT, UPDATE')
         AND has_sequence_privilege('replay_worker', 'public.user_milestones_id_seq', 'USAGE')
         AND has_column_privilege('replay_worker', 'public.player_ratings', 'peak', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.tournament_participants', 'points', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.tournaments', 'status', 'SELECT') AS ok
  UNION ALL
  SELECT 'dispatch: claims and settles notifications, prunes dead push devices, reserves the email budget',
         has_table_privilege('replay_worker', 'public.notifications', 'SELECT, INSERT, UPDATE, DELETE')
         AND has_sequence_privilege('replay_worker', 'public.notifications_id_seq', 'USAGE')
         AND has_table_privilege('replay_worker', 'public.push_subscriptions', 'SELECT, UPDATE, DELETE')
         AND has_table_privilege('replay_worker', 'public.email_budget_days', 'SELECT, INSERT, UPDATE, DELETE')
         AND has_function_privilege('replay_worker', 'public.notification_recipient_email(bigint)', 'EXECUTE')
         AND NOT has_function_privilege('public', 'public.notification_recipient_email(bigint)', 'EXECUTE')
  UNION ALL
  SELECT 'reminders and DST: reads opt-ins and derived minutes, rewrites only the derived minutes',
         has_column_privilege('replay_worker', 'public.user_settings', 'reminderUtcMinute', 'SELECT, UPDATE')
         AND has_column_privilege('replay_worker', 'public.user_settings', 'pushOptIns', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.user_settings', 'prefs', 'UPDATE')
         AND NOT has_column_privilege('replay_worker', 'public.user_settings', 'emailOptIns', 'UPDATE')
         AND NOT has_table_privilege('replay_worker', 'public.user_settings', 'SELECT')
  UNION ALL
  SELECT 'export and purge: moves existing rows only (the web creates them)',
         has_table_privilege('replay_worker', 'public.data_export_jobs', 'SELECT, UPDATE')
         AND has_table_privilege('replay_worker', 'public.account_deletions', 'SELECT, UPDATE')
         AND NOT has_table_privilege('replay_worker', 'public.data_export_jobs', 'INSERT')
         AND NOT has_table_privilege('replay_worker', 'public.account_deletions', 'INSERT')
         AND NOT has_table_privilege('replay_worker', 'public.account_deletions', 'DELETE')
  UNION ALL
  SELECT 'export: the coach text only through export_coach_threads(); the review log and the membership summary (P10-WP5)',
         has_function_privilege('replay_worker', to_regprocedure('public.export_coach_threads(bigint,bigint,integer)'), 'EXECUTE')
         AND NOT has_function_privilege('public', to_regprocedure('public.export_coach_threads(bigint,bigint,integer)'), 'EXECUTE')
         AND NOT has_column_privilege('replay_worker', 'public.coach_messages', 'text', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.coach_threads', 'subjectKey', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.training_attempts', 'cardId', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.users', 'subscriptionStatus', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.users', 'subscriptionId', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.coach_messages', 'text', 'UPDATE')
  UNION ALL
  SELECT 'housekeeping: prunes username_history (reads only its key and time)',
         has_table_privilege('replay_worker', 'public.username_history', 'DELETE')
         AND has_column_privilege('replay_worker', 'public.username_history', 'changedAt', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.username_history', 'userId', 'SELECT')
  UNION ALL
  SELECT 'never reads users.email, never writes users, never reads blocks',
         NOT has_column_privilege('replay_worker', 'public.users', 'email', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.users', 'username', 'UPDATE')
         AND NOT has_column_privilege('replay_worker', 'public.users', 'pausedFrom', 'UPDATE')
         AND NOT has_column_privilege('replay_worker', 'public.users', 'avatarKey', 'UPDATE')
         AND NOT has_table_privilege('replay_worker', 'public.user_blocks', 'SELECT')
) checks;

\else
  \echo 'replay_worker does not exist on this database: nothing changed'
\endif
