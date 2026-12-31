-- replay_backup: the read-only role of the worker's BACKUP job (phase-13 plan D9, §6.3, §7.6; P13-D1). `pg_dump -Fc`
-- connects as this role to the DIRECT host (pg_dump needs a session, not the transaction pooler) and reads every table
-- and sequence of schema public. It can never write: no INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER, no sequence
-- USAGE/UPDATE (nextval/setval), no CREATE, no other role's membership, and every session it opens is read-only by
-- default. It does read _prisma_migrations: a restored dump must carry the migration history.
--
-- Not a Prisma migration: roles are cluster objects, and Neon keeps roles per branch. Run it as the branch owner (the
-- DIRECT_URL user), AFTER `prisma migrate deploy`, through the ordered production set (packages/db/sql/production/
-- order.json, `pnpm tsx scripts/db/apply-roles.ts`), or alone:
--
--   BK_PASSWORD="$(openssl rand -hex 24)"
--   psql "$OWNER_DIRECT_URL" -X -v ON_ERROR_STOP=1 -v bk_password="$BK_PASSWORD" -f packages/db/scripts/roles/replay_backup.sql
--
-- Create the role with SQL, not in the Neon console (console roles join neon_superuser, which the self-check refuses).
-- Store the password only in the worker's env file as BACKUP_DATABASE_URL (direct host, never the -pooler one). Never on
-- the old project shy-morning-50748774.
--
-- Guarded (as replay_worker.sql): without the role and without -v bk_password the script changes nothing and says so.
-- Idempotent: an existing role keeps its password (rotate with ALTER ROLE … PASSWORD); grants, the REVOKE of anything
-- that writes, default privileges and settings are re-applied, so a re-run also narrows a role somebody widened.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

-- 1. The role (LOGIN, no other attributes). Guard: no role and no password = nothing to do.
SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_backup') AS role_exists \gset
\if :role_exists
  \echo 'replay_backup exists: password unchanged'
\else
  \if :{?bk_password}
    SELECT format(
      'CREATE ROLE replay_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION PASSWORD %L',
      :'bk_password'
    ) \gexec
    \echo 'replay_backup created'
  \else
    \echo 'replay_backup does not exist and no -v bk_password was given: nothing changed'
  \endif
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_backup') AS role_ready \gset
\if :role_ready

-- 2. Settings (plan §6.3): a dump of the whole branch can take minutes and holds one transaction open, so neither
--    timeout may cut it; every session is read-only unless it says otherwise (pg_dump opens READ ONLY anyway).
ALTER ROLE replay_backup SET statement_timeout = 0;
ALTER ROLE replay_backup SET idle_in_transaction_session_timeout = 0;
ALTER ROLE replay_backup SET default_transaction_read_only = on;

-- 3. Read everything in schema public; write nothing.
SELECT format('GRANT CONNECT ON DATABASE %I TO replay_backup', current_database()) \gexec
GRANT USAGE ON SCHEMA public TO replay_backup;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM replay_backup;
REVOKE USAGE, UPDATE ON ALL SEQUENCES IN SCHEMA public FROM replay_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO replay_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO replay_backup;   -- pg_dump reads each sequence's last_value

-- 4. Tables and sequences the owner creates later (every future migration) are readable too.
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON TABLES TO replay_backup', current_user) \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON SEQUENCES TO replay_backup', current_user) \gexec

-- 5. Verification: every row must say ok = true.
\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'role can log in, has no elevated attributes' AS check_name,
         rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication) AS ok
    FROM pg_roles WHERE rolname = 'replay_backup'
  UNION ALL
  SELECT 'member of no other role (e.g. neon_superuser)',
         NOT EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = 'replay_backup')
  UNION ALL
  SELECT 'no CREATE on schema public', NOT has_schema_privilege('replay_backup', 'public', 'CREATE')
  UNION ALL
  SELECT 'SELECT on every table, view and materialized view in public (incl. _prisma_migrations)',
         NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
                        AND NOT has_table_privilege('replay_backup', c.oid, 'SELECT'))
  UNION ALL
  SELECT 'SELECT on every sequence in public',
         NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                      WHERE n.nspname = 'public' AND c.relkind = 'S'
                        -- CASE: the planner may evaluate the function before the relkind filter (pg_toast rows).
                        AND CASE WHEN c.relkind = 'S' THEN NOT has_sequence_privilege('replay_backup', c.oid, 'SELECT') END)
  UNION ALL
  SELECT 'no DML, TRUNCATE, REFERENCES or TRIGGER on any table, no column-level INSERT/UPDATE',
         NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
                        AND (has_table_privilege('replay_backup', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                             OR has_any_column_privilege('replay_backup', c.oid, 'INSERT, UPDATE, REFERENCES')))
  UNION ALL
  SELECT 'no USAGE or UPDATE on any sequence (no nextval/setval)',
         NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                      WHERE n.nspname = 'public' AND c.relkind = 'S'
                        AND CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('replay_backup', c.oid, 'USAGE, UPDATE') END)
  UNION ALL
  SELECT 'default privileges: SELECT on future tables and sequences',
         EXISTS (SELECT 1 FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace, aclexplode(d.defaclacl) a
                  WHERE n.nspname = 'public' AND d.defaclrole = current_user::regrole AND d.defaclobjtype = 'r'
                    AND a.grantee = 'replay_backup'::regrole AND a.privilege_type = 'SELECT')
         AND EXISTS (SELECT 1 FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace, aclexplode(d.defaclacl) a
                      WHERE n.nspname = 'public' AND d.defaclrole = current_user::regrole AND d.defaclobjtype = 'S'
                        AND a.grantee = 'replay_backup'::regrole AND a.privilege_type = 'SELECT')
         AND NOT EXISTS (SELECT 1 FROM pg_default_acl d, aclexplode(d.defaclacl) a
                          WHERE a.grantee = 'replay_backup'::regrole AND a.privilege_type <> 'SELECT')
  UNION ALL
  SELECT 'settings: statement_timeout 0, idle_in_transaction_session_timeout 0, read-only sessions',
         (SELECT count(*) FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole, unnest(s.setconfig) c
           WHERE r.rolname = 'replay_backup' AND s.setdatabase = 0
             AND c IN ('statement_timeout=0', 'idle_in_transaction_session_timeout=0', 'default_transaction_read_only=on')) = 3
) checks;

\else
  \echo 'replay_backup does not exist on this database: nothing changed'
\endif
