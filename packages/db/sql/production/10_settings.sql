-- Production roles, step 2 of the ordered set (phase-13 plan §6.3 role table; order.json; P13-D1). T-3 d, as the
-- branch owner, after 00_assert_roles.sql. Per-role timeouts, the same values the per-role files set (a unit test,
-- scripts/db/apply-roles.test.ts, compares them): packages/db/sql/roles.sql (replay_realtime),
-- scripts/db/replay-app-role.sql (replay_app), packages/db/scripts/roles/replay_worker.sql (replay_worker),
-- packages/db/scripts/roles/replay_backup.sql (replay_backup). Idempotent.

\set ON_ERROR_STOP on
\set QUIET on

-- web: a runaway statement or an abandoned transaction cannot hold locks for minutes (DB-17).
ALTER ROLE replay_app SET statement_timeout = '15s';
ALTER ROLE replay_app SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE replay_app SET lock_timeout = '5s';

-- socket (P2 §6.7).
ALTER ROLE replay_realtime SET statement_timeout = '5s';
ALTER ROLE replay_realtime SET lock_timeout = '3s';
ALTER ROLE replay_realtime SET idle_in_transaction_session_timeout = '10s';

-- worker (P3).
ALTER ROLE replay_worker SET statement_timeout = '60s';
ALTER ROLE replay_worker SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE replay_worker SET lock_timeout = '5s';

-- backup: dump sessions only; never cut, always read-only.
ALTER ROLE replay_backup SET statement_timeout = 0;
ALTER ROLE replay_backup SET idle_in_transaction_session_timeout = 0;
ALTER ROLE replay_backup SET default_transaction_read_only = on;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT r.rolname || ' timeouts set' AS check_name,
         (SELECT count(*) FROM pg_db_role_setting s, unnest(s.setconfig) c
           WHERE s.setrole = r.oid AND s.setdatabase = 0 AND c = ANY (e.expected)) = cardinality(e.expected) AS ok
    FROM pg_roles r
    JOIN (VALUES
      ('replay_app', ARRAY['statement_timeout=15s', 'idle_in_transaction_session_timeout=30s', 'lock_timeout=5s']),
      ('replay_realtime', ARRAY['statement_timeout=5s', 'lock_timeout=3s', 'idle_in_transaction_session_timeout=10s']),
      ('replay_worker', ARRAY['statement_timeout=60s', 'idle_in_transaction_session_timeout=30s', 'lock_timeout=5s']),
      ('replay_backup', ARRAY['statement_timeout=0', 'idle_in_transaction_session_timeout=0', 'default_transaction_read_only=on'])
    ) AS e(rolname, expected) ON e.rolname = r.rolname
) checks
ORDER BY check_name;
