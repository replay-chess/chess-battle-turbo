-- replay_realtime (the socket server) grants for M12 (phase-12 plan 6.3, D12-4; P2's role from
-- packages/db/sql/roles.sql). What the socket does with P12 data:
--   * the scoring clause of the one finish statement (plan 8.1) reads the arena row (status, endsAt, scoring, …) and
--     bumps tournaments."standingsVersion" / "updatedAt"; it writes tournament_participants (score, streak, fire,
--     counters: roles.sql's table-level SELECT, UPDATE already covers every M12 column) and game_players
--     ("tournamentPoints", "tournamentFire": roles.sql's table-level SELECT, INSERT, UPDATE already covers them);
--   * the runtime (TournamentRuntime, StandingsMirror) reads the arena columns of plan 6.3 and the members' handles
--     (users.username, P10's column; granted here only if it is missing);
--   * games."tournamentPositionOrder" (new in M12): roles.sql grants SELECT on games column by column, computed when it
--     runs, so a database whose roles.sql ran before M12 (the Neon dev branch) lacks it; granted here;
--   * pairing, start, delay, cancel and finalize go through the web's internal routes (D12-4): the socket never
--     inserts into tournaments, tournament_participants or tournament_positions, never reads tournament_positions,
--     and never reads tournaments."inviteCode" (invite codes are never in a public or socket payload, D12-8).
-- P10's socket.p10.sql grants nothing of this (it covers user_blocks and users.visibility).
--
-- Run it as the branch owner, after `prisma migrate deploy` (M12, 20261203100000_m12_tournaments_admin and
-- 20261203100100_m12v_validate_tournament_host_fk) and after packages/db/sql/roles.sql, socket.p3.sql, socket.p9.sql and
-- socket.p10.sql, on the Neon `dev` branch (project withered-cake-82837167) or a local/CI Postgres; P13 repeats it on
-- production. Never on the old project shy-morning-50748774:
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/socket.p12.sql
--
-- Guarded: without a replay_realtime role it changes nothing and says so. Idempotent. Each check names one privilege per
-- has_column_privilege call (a comma list would be true when ANY of the listed privileges is held).

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.tournament_positions') IS NOT NULL AND to_regclass('public.games_tournament_live_idx') IS NOT NULL
       AS m12_applied \gset
\if :m12_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M12 is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_realtime') AS role_ready \gset
\if :role_ready

GRANT SELECT (id, "referenceId", slug, name, status, visibility, "scheduledStartAt", "lobbyOpensAt", "startedAt",
              "endsAt", "lateJoinUntil", "durationMinutes", "initialTimeSeconds", "incrementSeconds",
              "participantCount", "standingsVersion", scoring, "finalizedAt") ON tournaments TO replay_realtime;
GRANT UPDATE ("standingsVersion", "updatedAt") ON tournaments TO replay_realtime;   -- the scoring clause only (D12-4)
GRANT SELECT ("tournamentPositionOrder") ON games TO replay_realtime;               -- loadLiveGame / the finish clause

-- users.username (P10's column): only once the column exists and only if no earlier script granted it.
SELECT EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'username')
       AND NOT has_column_privilege('replay_realtime', 'public.users', 'username', 'SELECT') AS grant_username \gset
\if :grant_username
GRANT SELECT (username) ON users TO replay_realtime;                                 -- standings and top-board handles
\endif

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'reads the arena columns of plan 6.3 (tournaments)' AS check_name,
         has_column_privilege('replay_realtime', 'public.tournaments', 'slug', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'status', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'visibility', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'scheduledStartAt', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'lobbyOpensAt', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'startedAt', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'endsAt', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'lateJoinUntil', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'durationMinutes', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'initialTimeSeconds', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'incrementSeconds', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'participantCount', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'standingsVersion', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'scoring', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'finalizedAt', 'SELECT') AS ok
  UNION ALL
  SELECT 'updates only standingsVersion and updatedAt of tournaments; inserts no tournament row',
         has_column_privilege('replay_realtime', 'public.tournaments', 'standingsVersion', 'UPDATE')
         AND has_column_privilege('replay_realtime', 'public.tournaments', 'updatedAt', 'UPDATE')
         AND NOT has_column_privilege('replay_realtime', 'public.tournaments', 'status', 'UPDATE')
         AND NOT has_column_privilege('replay_realtime', 'public.tournaments', 'scoring', 'UPDATE')
         AND NOT has_column_privilege('replay_realtime', 'public.tournaments', 'finalStandings', 'UPDATE')
         AND NOT has_column_privilege('replay_realtime', 'public.tournaments', 'participantCount', 'UPDATE')
         AND NOT has_table_privilege('replay_realtime', 'public.tournaments', 'INSERT')
         AND NOT has_table_privilege('replay_realtime', 'public.tournament_participants', 'INSERT')
  UNION ALL
  SELECT 'never reads invite codes, the frozen results or the host (tournaments)',
         NOT has_column_privilege('replay_realtime', 'public.tournaments', 'inviteCode', 'SELECT')
         AND NOT has_column_privilege('replay_realtime', 'public.tournaments', 'finalStandings', 'SELECT')
         AND NOT has_column_privilege('replay_realtime', 'public.tournaments', 'hostUserId', 'SELECT')
  UNION ALL
  SELECT 'scoring clause writes the M12 participant and game_players columns',
         has_column_privilege('replay_realtime', 'public.tournament_participants', 'score', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'score', 'UPDATE')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'streak', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'streak', 'UPDATE')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'fire', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'fire', 'UPDATE')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'whiteCount', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'whiteCount', 'UPDATE')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'blackCount', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'blackCount', 'UPDATE')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'lastOpponentId', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'lastOpponentId', 'UPDATE')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'joinOrder', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.tournament_participants', 'withdrawnAt', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.game_players', 'tournamentPoints', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.game_players', 'tournamentPoints', 'INSERT')
         AND has_column_privilege('replay_realtime', 'public.game_players', 'tournamentPoints', 'UPDATE')
         AND has_column_privilege('replay_realtime', 'public.game_players', 'tournamentFire', 'SELECT')
         AND has_column_privilege('replay_realtime', 'public.game_players', 'tournamentFire', 'INSERT')
         AND has_column_privilege('replay_realtime', 'public.game_players', 'tournamentFire', 'UPDATE')
  UNION ALL
  SELECT 'reads games.tournamentPositionOrder (new M12 column)',
         has_column_privilege('replay_realtime', 'public.games', 'tournamentPositionOrder', 'SELECT')
  UNION ALL
  SELECT 'reads member handles (users.username), still never users.email',
         (NOT EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'username')
          OR has_column_privilege('replay_realtime', 'public.users', 'username', 'SELECT'))
         AND NOT has_column_privilege('replay_realtime', 'public.users', 'email', 'SELECT')
         AND NOT has_column_privilege('replay_realtime', 'public.users', 'role', 'UPDATE')
  UNION ALL
  SELECT 'no access to tournament_positions (positions come from the web, INT-9)',
         NOT has_table_privilege('replay_realtime', 'public.tournament_positions', 'SELECT')
         AND NOT has_table_privilege('replay_realtime', 'public.tournament_positions', 'INSERT')
         AND NOT has_table_privilege('replay_realtime', 'public.tournament_positions', 'UPDATE')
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
