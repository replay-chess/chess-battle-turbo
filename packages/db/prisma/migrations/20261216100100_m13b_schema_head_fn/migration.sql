-- kind: expand
-- m13b (Phase 13, phase-13 plan 7.1 R1; interface check R4): schema_head(), the applied schema head for
-- GET /api/health?deep=1, so the release smoke can assert that production runs the newest migration folder.
--
-- The plan's first idea (GRANT SELECT ON "_prisma_migrations" TO replay_app) contradicts P1's role self-check
-- ("no access to _prisma_migrations", scripts/db/replay-app-role.sql), so the web reads the head through this
-- SECURITY DEFINER function instead: it returns two values and nothing else of the table (no checksums, no logs).
-- It runs with the rights of its owner (the role that ran `prisma migrate deploy`). plpgsql, so the body is not bound
-- at create time. The search path is pinned (pg_temp last, so a caller's temporary table cannot stand in for the
-- real one) and the table is schema-qualified.
--
--   head     the newest finished, not rolled back migration_name (folders sort by their timestamp prefix, the
--            order `prisma migrate deploy` applies them in); NULL on a database without any
--   applied  how many finished, not rolled back migrations there are
--
-- EXECUTE is revoked from PUBLIC; packages/db/scripts/roles/replay_app.p13.sql grants it to replay_app (roles are
-- cluster objects and live outside the migrations). Without that grant, or before this migration, the health route
-- omits `schema` and still answers 200. Additive: no table is touched.
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION schema_head()
RETURNS TABLE(head text, applied integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN QUERY
  SELECT (SELECT m.migration_name
            FROM public."_prisma_migrations" m
           WHERE m.finished_at IS NOT NULL AND m.rolled_back_at IS NULL
           ORDER BY m.migration_name DESC
           LIMIT 1)::text,
         (SELECT count(*)
            FROM public."_prisma_migrations" m
           WHERE m.finished_at IS NOT NULL AND m.rolled_back_at IS NULL)::integer;
END;
$fn$;

REVOKE ALL ON FUNCTION schema_head() FROM PUBLIC;
