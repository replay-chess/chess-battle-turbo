-- Target check before the restore (phase-13 plan §6.4 "Target check"; P13-D1). READ-ONLY: SELECT / SET only (a unit
-- test, scripts/db/launch-sql.test.ts, refuses any other statement). Run against the NEW production branch right
-- before the data-only restore, as the branch owner:
--
--   pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --read launch/sql/target-check.sql [--i-am-in-the-window]
--
-- It answers whether the target is exactly the 17 baseline migrations (all finished, none rolled back, no other row in
-- _prisma_migrations) and whether every table except _prisma_migrations is empty. The last rows are `check_name|ok`
-- self-checks; apply-roles exits 1 unless every one is t. Any f: STOP and ask the owner (never restore into a branch
-- that has rows).

SET statement_timeout = '60s';
SET lock_timeout = '2s';
SET default_transaction_read_only = on;
SET application_name = 'replay-launch-target-check';

-- Server and database.
SELECT 'server' AS probe, current_setting('server_version_num') AS server_version_num, current_database() AS database_name,
       current_user AS connected_as, pg_database_size(current_database()) AS database_bytes;

-- Migration history against the 17 baseline folders.
SELECT 'migrations_vs_baseline' AS probe, coalesce(e.name, m.migration_name) AS migration_name,
       CASE WHEN m.migration_name IS NULL THEN 'missing'
            WHEN e.name IS NULL THEN 'extra'
            WHEN NOT m.applied THEN 'not_applied'
            ELSE 'ok' END AS status
  FROM (VALUES
    ('20251020183053_init_complete_schema'),
    ('20251101000000_remove_invite_code'),
    ('20251229164010_chess_battle_migration'),
    ('20260115122112_add_chess_positions_table'),
    ('20260115124049_add_chess_position_to_game'),
    ('20260120172333_add_legends_table'),
    ('20260121112833_add_is_visible_to_legends'),
    ('20260121113527_change_is_visible_default_to_false'),
    ('20260124082415_add_unique_constraint_to_legend_name'),
    -- a committed migration folder name of the old site (its previous billing provider's customer column)
    ('20260217000000_add_dodo_customer_id'),
    ('20260308000000_sync_catchup'),
    ('20260308031502_remove_wallet_system'),
    ('20260310140650_add_explanation_fields'),
    ('20260312212505_add_opening_explanation_columns'),
    ('20260313014347_add_opening_id_to_game'),
    ('20260910000000_add_subscription_entitlement'),
    ('20261101000000_add_free_trial')
  ) AS e(name)
  FULL JOIN (SELECT migration_name, bool_or(finished_at IS NOT NULL AND rolled_back_at IS NULL) AS applied
               FROM _prisma_migrations GROUP BY migration_name) m ON m.migration_name = e.name
 ORDER BY 2;

-- Row counts of every table (exact; query_to_xml runs one SELECT count(*) per table).
SELECT 'tables' AS probe, c.relname AS table_name,
       (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint AS row_count
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
 ORDER BY 2;

-- Runtime roles present (created at T-3 d by the ordered role set).
SELECT 'roles' AS probe, r.rolname AS role_name,
       CASE WHEN r.rolcanlogin THEN 'login' ELSE 'nologin' END AS login_state
  FROM pg_roles r
 WHERE r.rolname IN ('replay_app', 'replay_realtime', 'replay_worker', 'replay_backup')
 ORDER BY 2;

-- Verdict.
WITH mig AS (
  SELECT count(*) FILTER (WHERE applied) AS applied_baseline,
         (SELECT count(DISTINCT migration_name) FROM _prisma_migrations) AS distinct_rows
    FROM (SELECT migration_name, bool_or(finished_at IS NOT NULL AND rolled_back_at IS NULL) AS applied
            FROM _prisma_migrations GROUP BY migration_name) m
   -- the list holds a committed migration folder name of the old site (20260217000000_…: its old billing customer column)
   WHERE migration_name IN (
     '20251020183053_init_complete_schema', '20251101000000_remove_invite_code', '20251229164010_chess_battle_migration',
     '20260115122112_add_chess_positions_table', '20260115124049_add_chess_position_to_game', '20260120172333_add_legends_table',
     '20260121112833_add_is_visible_to_legends', '20260121113527_change_is_visible_default_to_false',
     '20260124082415_add_unique_constraint_to_legend_name', '20260217000000_add_dodo_customer_id', '20260308000000_sync_catchup',
     '20260308031502_remove_wallet_system', '20260310140650_add_explanation_fields', '20260312212505_add_opening_explanation_columns',
     '20260313014347_add_opening_id_to_game', '20260910000000_add_subscription_entitlement', '20261101000000_add_free_trial')
), rows AS (
  SELECT coalesce(sum((xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint), 0) AS total
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname <> '_prisma_migrations'
), checks AS (
  SELECT 'exactly the 17 baseline migrations, all applied, nothing else' AS check_name,
         (SELECT applied_baseline = 17 AND distinct_rows = 17 FROM mig) AS ok
  UNION ALL
  SELECT 'every table except _prisma_migrations is empty', (SELECT total = 0 FROM rows)
)
SELECT check_name, ok FROM checks
UNION ALL
SELECT 'target_ok', bool_and(ok) FROM checks;
