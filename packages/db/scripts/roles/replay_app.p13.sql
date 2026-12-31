-- replay_app (web) grant for M13b (phase-13 plan 7.1 R1, 6.3; interface check R4). GET /api/health?deep=1 reads the
-- applied schema head through the SECURITY DEFINER function schema_head() (migration
-- 20261216100100_m13b_schema_head_fn), which returns the newest finished migration name and the applied count and
-- nothing else of "_prisma_migrations". The migration revokes EXECUTE from PUBLIC; this file grants it to replay_app
-- only. replay_app keeps no privilege on "_prisma_migrations" itself (P1's self-check, scripts/db/replay-app-role.sql,
-- stays true; re-asserted below). Run it as the branch owner after `prisma migrate deploy` has applied M13b, on the
-- Neon `dev` branch, in the production window (plan 8.3 step 8) or on a local/CI Postgres; never on the old project
-- shy-morning-50748774:
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/replay_app.p13.sql
--
-- Guarded: without a replay_app role it changes nothing and says so. Idempotent. Without this grant the health route
-- still answers 200 and only omits `schema`.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regprocedure('public.schema_head()') IS NOT NULL AS m13b_applied \gset
\if :m13b_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M13b is not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_app') AS role_ready \gset
\if :role_ready

GRANT EXECUTE ON FUNCTION public.schema_head() TO replay_app;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'reads the schema head (health deep): EXECUTE on schema_head(), a SECURITY DEFINER function' AS check_name,
         has_function_privilege('replay_app', 'public.schema_head()', 'EXECUTE')
         AND (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.schema_head()'::regprocedure) AS ok
  UNION ALL
  SELECT 'schema_head() is not executable by PUBLIC',
         NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      WHERE p.oid = 'public.schema_head()'::regprocedure AND a.grantee = 0 AND a.privilege_type = 'EXECUTE')
  UNION ALL
  SELECT 'still no access to _prisma_migrations',
         to_regclass('public._prisma_migrations') IS NULL
         OR NOT (has_table_privilege('replay_app', 'public._prisma_migrations', 'SELECT')
                 OR has_table_privilege('replay_app', 'public._prisma_migrations', 'INSERT')
                 OR has_table_privilege('replay_app', 'public._prisma_migrations', 'UPDATE')
                 OR has_table_privilege('replay_app', 'public._prisma_migrations', 'DELETE')
                 OR has_table_privilege('replay_app', 'public._prisma_migrations', 'TRUNCATE')
                 OR has_any_column_privilege('replay_app', 'public._prisma_migrations', 'SELECT'))
) checks;

\else
  \echo 'replay_app does not exist on this database: nothing changed'
\endif
