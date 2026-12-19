-- replay_worker grants for M12 (phase-12 plan §7.8 "Podium milestone", §8.7 TOURNAMENT_PODIUM evaluator): the P10
-- MILESTONES_EVALUATE job (and the daily p10-milestones slice) read the frozen standings that INT-11b finalize writes,
-- instead of deriving a podium from the legacy `points` column (P10's adapter, swapped by P12-C2):
--   SELECT t.slug, t.name, p."finalRank" FROM tournament_participants p JOIN tournaments t ON t.id = p."tournamentId"
--    WHERE p."userId" = $u AND p."finalRank" <= 3 AND t."finalizedAt" IS NOT NULL
-- and the milestone's mini board is the tournament's position 0 (tournament_positions.fen, a snapshot).
-- Least privilege, as the earlier files: column grants only, read-only; never the invite code, the scoring rules, the
-- frozen standings document, the host or any write on a tournament table (the web and the socket own those).
--
-- Run it after replay_worker.sql (which creates the role), replay_worker.p10.sql, and after `prisma migrate deploy`
-- has applied M12 (20261203100000_m12_tournaments_admin), on the Neon `dev` branch (project withered-cake-82837167) or a
-- local/CI Postgres; P13 repeats it on production. Never on shy-morning-50748774.
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/replay_worker.p12.sql
--
-- Guarded: without a replay_worker role it changes nothing and says so. Idempotent.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.tournament_positions') IS NOT NULL
       AND EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'tournament_participants' AND column_name = 'finalRank')
       AS m12_applied \gset
\if :m12_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M12 is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_worker') AS role_ready \gset
\if :role_ready

GRANT SELECT ("finalRank", "gamesPlayed") ON tournament_participants TO replay_worker;
GRANT SELECT (slug, "finalizedAt") ON tournaments TO replay_worker;
GRANT SELECT ("tournamentId", "order", fen) ON tournament_positions TO replay_worker;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'podium: reads the frozen rank, the slug and finalizedAt, and position 0''s FEN' AS check_name,
         has_column_privilege('replay_worker', 'public.tournament_participants', 'finalRank', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.tournament_participants', 'gamesPlayed', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.tournaments', 'slug', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.tournaments', 'finalizedAt', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.tournament_positions', 'fen', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.tournament_positions', 'order', 'SELECT') AS ok
  UNION ALL
  SELECT 'never the invite code, the scoring rules, the frozen standings document or the host',
         NOT has_column_privilege('replay_worker', 'public.tournaments', 'inviteCode', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.tournaments', 'scoring', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.tournaments', 'finalStandings', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.tournaments', 'hostUserId', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.tournament_positions', 'note', 'SELECT')
  UNION ALL
  SELECT 'never writes a tournament table',
         NOT has_table_privilege('replay_worker', 'public.tournaments', 'INSERT')
         AND NOT has_column_privilege('replay_worker', 'public.tournaments', 'finalizedAt', 'UPDATE')
         AND NOT has_column_privilege('replay_worker', 'public.tournament_participants', 'finalRank', 'UPDATE')
         AND NOT has_table_privilege('replay_worker', 'public.tournament_participants', 'INSERT')
         AND NOT has_table_privilege('replay_worker', 'public.tournament_participants', 'DELETE')
         AND NOT has_table_privilege('replay_worker', 'public.tournament_positions', 'INSERT')
         AND NOT has_table_privilege('replay_worker', 'public.tournament_positions', 'DELETE')
) checks;

\else
  \echo 'replay_worker does not exist on this database: nothing changed'
\endif
