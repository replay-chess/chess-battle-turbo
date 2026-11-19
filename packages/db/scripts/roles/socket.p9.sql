-- replay_realtime (the socket server) grants for M9 (phase-09 plan 6.3, 7.7, 8.2.7, 8.6; P2's role from
-- packages/db/sql/roles.sql). The socket rates games and matches players:
--   * player_ratings: SELECT, INSERT, UPDATE. The finish statement's `pr` fragment upserts both players' rows
--     (src/live/finish.fragments.p9.ts: INSERT … ON CONFLICT ("userId", pool) DO UPDATE … WHERE games = EXCLUDED.games - 1),
--     loadLiveGame reads the two rows of a rated game in its LATERAL, the cold-cache read on `queue:join` (plan 7.7) and
--     repairRatings (WS) read and rewrite them. No DELETE: ratings are never removed by the socket (the user delete
--     cascades as the owner);
--   * nothing else is new: createMatchedGame (src/live/createMatchedGame.ts) inserts into games and game_players and
--     reads game_players for the pair cap, which roles.sql already grants (games has no M9 column, so the column-by-
--     column SELECT on games needs no re-run). The socket has no access to challenges or user_settings (plan 6.3: no
--     watch code, R21).
--
-- Run it as the branch owner, after `prisma migrate deploy` (M9, 20261118090000_m9_play_challenges_ratings) and after
-- packages/db/sql/roles.sql and socket.p3.sql, on the Neon `dev` branch (project withered-cake-82837167) or a local/CI
-- Postgres; P13 repeats it on production. Never on the old project shy-morning-50748774:
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/socket.p9.sql
--
-- Guarded: without a replay_realtime role it changes nothing and says so. Idempotent.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.player_ratings') IS NOT NULL AND to_regclass('public.challenges') IS NOT NULL
       AND to_regclass('public.game_players_h2h_idx') IS NOT NULL AS m9_applied \gset
\if :m9_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M9 is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_realtime') AS role_ready \gset
\if :role_ready

GRANT SELECT, INSERT, UPDATE ON player_ratings TO replay_realtime;     -- finish fragment, session load, repair, cold read

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'reads and upserts player_ratings (finish fragment, session load, repair)' AS check_name,
         has_table_privilege('replay_realtime', 'public.player_ratings', 'SELECT, INSERT, UPDATE') AS ok
  UNION ALL
  SELECT 'creates matched games: INSERT games and game_players, reads game_players for the pair cap',
         has_table_privilege('replay_realtime', 'public.games', 'INSERT')
         AND has_column_privilege('replay_realtime', 'public.games', 'referenceId', 'SELECT')
         AND has_table_privilege('replay_realtime', 'public.game_players', 'SELECT, INSERT')
         AND has_sequence_privilege('replay_realtime', 'public.games_id_seq', 'USAGE')
  UNION ALL
  SELECT 'no access to challenges or user_settings',
         NOT has_table_privilege('replay_realtime', 'public.challenges', 'SELECT')
         AND NOT has_table_privilege('replay_realtime', 'public.challenges', 'UPDATE')
         AND NOT has_table_privilege('replay_realtime', 'public.user_settings', 'SELECT')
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
