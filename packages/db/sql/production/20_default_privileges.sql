-- Production roles, step 3 of the ordered set (phase-13 plan §6.3; order.json; P13-D1). T-3 d, as the branch owner
-- (the role that runs `prisma migrate deploy` and so owns every future table), after 10_settings.sql.
--
-- Tables and sequences created by later migrations get:
--   replay_app    SELECT, INSERT, UPDATE, DELETE on tables; USAGE, SELECT on sequences (as scripts/db/replay-app-role.sql);
--   replay_backup SELECT on tables and sequences (as packages/db/scripts/roles/replay_backup.sql).
-- Deliberately NOT replay_worker or replay_realtime: their files grant exact tables and columns per phase (least
-- privilege; replay_worker.sql header: later phases add PII tables), so the plan draft's "GRANT SELECT ON TABLES TO
-- replay_worker" default is not applied (the code wins over the plan). Idempotent.

\set ON_ERROR_STOP on
\set QUIET on

SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO replay_app', current_user) \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO replay_app', current_user) \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON TABLES TO replay_backup', current_user) \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON SEQUENCES TO replay_backup', current_user) \gexec

\set QUIET off
SELECT check_name, ok FROM (
  SELECT e.grantee || ' default ' || e.objtype || ' ' || e.privs AS check_name,
         (SELECT array_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type)
            FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace, aclexplode(d.defaclacl) a
           WHERE n.nspname = 'public' AND d.defaclrole = current_user::regrole
             AND d.defaclobjtype = left(e.objtype, 1)::"char"
             AND a.grantee = e.grantee::regrole) = string_to_array(e.privs, ',') AS ok
    FROM (VALUES
      ('replay_app', 'r(tables)', 'DELETE,INSERT,SELECT,UPDATE'),
      ('replay_app', 'S(sequences)', 'SELECT,USAGE'),
      ('replay_backup', 'r(tables)', 'SELECT'),
      ('replay_backup', 'S(sequences)', 'SELECT')
    ) AS e(grantee, objtype, privs)
  UNION ALL
  SELECT 'no default privileges for replay_worker or replay_realtime',
         NOT EXISTS (SELECT 1 FROM pg_default_acl d, aclexplode(d.defaclacl) a
                      WHERE a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('replay_worker', 'replay_realtime')))
) checks;
