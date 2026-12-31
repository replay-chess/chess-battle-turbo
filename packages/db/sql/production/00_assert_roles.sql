-- Production roles, step 1 of the ordered set (phase-13 plan §6.3; packages/db/sql/production/order.json; P13-D1).
-- Runs at T-3 d on the production branch (17 old migrations, no rows yet), as the branch owner, through
-- `pnpm tsx scripts/db/apply-roles.ts --stage t-3d` (host guard, dry run by default).
--
-- The four runtime roles must exist before anything grants to them. A role that exists keeps its password; a missing
-- role is created (LOGIN, no other attribute) only when its password variable is given (app_password, rt_password,
-- wk_password, bk_password: apply-roles passes them from APP_PASSWORD, RT_PASSWORD, WK_PASSWORD, BK_PASSWORD, never on
-- the command line). A missing role without its password stops the run. Roles are created with SQL, never in the Neon
-- console or with the API's create_postgres_role (those join neon_superuser, which every role file's self-check
-- refuses). Idempotent; the per-role files repeat the same guarded CREATE.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

-- The owner, never a runtime role, and allowed to create roles.
SELECT current_user NOT IN ('replay_app', 'replay_realtime', 'replay_worker', 'replay_backup')
       AND (SELECT rolcreaterole OR rolsuper FROM pg_roles WHERE rolname = current_user) AS owner_ok \gset
\if :owner_ok
\else
  DO $$ BEGIN RAISE EXCEPTION 'run the production role set as the branch owner (CREATEROLE), never as a runtime role'; END $$;
\endif

-- replay_app (web)
SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_app') AS has_app \gset
\if :has_app
  \echo 'replay_app exists: password unchanged'
\elif :{?app_password}
  SELECT format('CREATE ROLE replay_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD %L', :'app_password') \gexec
  \echo 'replay_app created'
\else
  DO $$ BEGIN RAISE EXCEPTION 'replay_app does not exist: set APP_PASSWORD (generated, e.g. openssl rand -hex 24)'; END $$;
\endif

-- replay_realtime (socket)
SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_realtime') AS has_rt \gset
\if :has_rt
  \echo 'replay_realtime exists: password unchanged'
\elif :{?rt_password}
  SELECT format('CREATE ROLE replay_realtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD %L', :'rt_password') \gexec
  \echo 'replay_realtime created'
\else
  DO $$ BEGIN RAISE EXCEPTION 'replay_realtime does not exist: set RT_PASSWORD (generated, e.g. openssl rand -hex 24)'; END $$;
\endif

-- replay_worker (analysis worker)
SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_worker') AS has_wk \gset
\if :has_wk
  \echo 'replay_worker exists: password unchanged'
\elif :{?wk_password}
  SELECT format('CREATE ROLE replay_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD %L', :'wk_password') \gexec
  \echo 'replay_worker created'
\else
  DO $$ BEGIN RAISE EXCEPTION 'replay_worker does not exist: set WK_PASSWORD (generated, e.g. openssl rand -hex 24)'; END $$;
\endif

-- replay_backup (BACKUP job, pg_dump)
SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_backup') AS has_bk \gset
\if :has_bk
  \echo 'replay_backup exists: password unchanged'
\elif :{?bk_password}
  SELECT format('CREATE ROLE replay_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD %L', :'bk_password') \gexec
  \echo 'replay_backup created'
\else
  DO $$ BEGIN RAISE EXCEPTION 'replay_backup does not exist: set BK_PASSWORD (generated, e.g. openssl rand -hex 24)'; END $$;
\endif

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'four runtime roles exist and can log in' AS check_name,
         (SELECT count(*) FROM pg_roles
           WHERE rolname IN ('replay_app', 'replay_realtime', 'replay_worker', 'replay_backup') AND rolcanlogin) = 4 AS ok
  UNION ALL
  SELECT 'no runtime role has an elevated attribute',
         NOT EXISTS (SELECT 1 FROM pg_roles
                      WHERE rolname IN ('replay_app', 'replay_realtime', 'replay_worker', 'replay_backup')
                        AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication))
  UNION ALL
  SELECT 'no runtime role is a member of another role (e.g. neon_superuser)',
         NOT EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
                      WHERE r.rolname IN ('replay_app', 'replay_realtime', 'replay_worker', 'replay_backup'))
) checks;
