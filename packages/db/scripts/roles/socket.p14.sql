-- replay_realtime grant for the consent rule of server-side analytics (docs/native/BACKEND-COMPLIANCE.md C1): the
-- game server reads the stored choice of the players its events are about, and sends nothing about the others.
-- Column grants only, so the earlier files' "no table-level access to user_settings" checks stay true. No migration
-- belongs to this file: user_settings.consent exists since M9.
--
-- Run it as the branch owner BEFORE the release that contains the rule: until then the lookup is refused and the
-- events of every account are dropped (never sent without consent). On the Neon `dev` branch (project
-- withered-cake-82837167), in the production window or on a local/CI Postgres; never on shy-morning-50748774:
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/socket.p14.sql
--
-- Guarded: without a replay_realtime role it changes nothing and says so. Idempotent.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'consent') AS m9_applied \gset
\if :m9_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M9 is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_realtime') AS role_ready \gset
\if :role_ready

GRANT SELECT ("userId", consent) ON user_settings TO replay_realtime;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'reads whether an account allows analytics (user_settings.consent), never writes it' AS check_name,
         has_column_privilege('replay_realtime', 'public.user_settings', 'consent', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.user_settings', 'userId', 'SELECT')
         AND NOT has_column_privilege('replay_realtime', 'public.user_settings', 'consent', 'INSERT, UPDATE') AS ok
  UNION ALL
  SELECT 'finds the account by its public reference',
         has_column_privilege('replay_realtime', 'public.users', 'id', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.users', 'referenceId', 'SELECT')
  UNION ALL
  SELECT 'no other column of user_settings (preferences, opt-ins)',
         NOT has_table_privilege('replay_realtime', 'public.user_settings', 'SELECT')
         AND NOT has_column_privilege('replay_realtime', 'public.user_settings', 'prefs', 'SELECT')
         AND NOT has_column_privilege('replay_realtime', 'public.user_settings', 'emailOptIns', 'SELECT')
) checks;

\else
  \echo 'replay_realtime does not exist on this database: nothing changed'
\endif
