-- Production extensions, the first step of the ordered set (phase-13 plan §6.3, ADB §5.4, ARCH §1.12.1; order.json;
-- P13-D1). T-3 d, as the branch owner. pg_stat_statements feeds the T+24 h slow-query review; it is reset at T+55
-- (`SELECT pg_stat_statements_reset();`, runbook) so the review sees only real traffic. Neon preloads the library;
-- a local Postgres needs `shared_preload_libraries=pg_stat_statements` for the view to answer (CREATE works without).
-- Idempotent. Not a Prisma migration: the shadow and CI databases must not need it.

\set ON_ERROR_STOP on
\set QUIET on

CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

\set QUIET off
SELECT 'pg_stat_statements installed' AS check_name,
       EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements') AS ok;
