-- Old production probe (phase-13 plan §6.4 "Probe", §8.4; launch/ASSUMPTIONS.md; P13-D1). READ-ONLY: SELECT / SET only
-- (scripts/db/launch-sql.test.ts refuses any other statement and any write keyword, also inside the dynamic
-- query_to_xml strings, which are SELECTs). The session is read-only before the first query.
--
-- Run by the OWNER only, with the owner's approval for a read of the old project (stage B: T-21 d, T-14 d and in each
-- rehearsal), writing the output OUTSIDE the repository (it lists admin reference ids):
--
--   pnpm tsx scripts/db/apply-roles.ts --url-env OLD_DIRECT_URL --read launch/sql/old-db-probe.sql \
--     --out ~/replay-launch/probe-<ts>.txt --i-am-in-the-window
--
-- Stage A runs it only against the local synthetic old database (oldprod in rc-p13-dev-pg). Errors do not stop the
-- probe (a drifted table or column only loses that query's rows; apply-roles prints the error lines). Every result
-- starts with a `probe` column naming the query, so the output is greppable:
--   server, migrations_table, migrations, migrations_vs_baseline, tables, columns, enums, indexes, constraints,
--   sequences, sequence_vs_max, extensions, roles, grants, column_grants, triggers, views, functions (drift catalogue, plan §8.4);
--   users_shape, admins, subscriptions, system_users, duplicates, games_status, games_gamedata, orphans, catalogue,
--   tournaments, linked_profiles, matchmaking, user_stats, time_range (data shape for the window and the backfills).
-- Data-shape queries assume the column names of the 17 baseline migrations; an error there IS drift (plan §8.4).

SET statement_timeout = '120s';
SET lock_timeout = '2s';
SET default_transaction_read_only = on;
SET application_name = 'replay-launch-old-db-probe';

-- ── Drift catalogue ────────────────────────────────────────────────────────────────────────────────────────────────

SELECT 'server' AS probe, version() AS server_version, current_setting('server_version_num') AS server_version_num,
       current_database() AS database_name, current_user AS connected_as,
       pg_database_size(current_database()) AS database_bytes, now() AS probed_at,
       current_setting('transaction_read_only') AS read_only_session;

SELECT 'migrations_table' AS probe, coalesce(to_regclass('public._prisma_migrations')::text, '(absent)') AS migrations_table;

SELECT 'migrations' AS probe, migration_name, started_at, finished_at, rolled_back_at, applied_steps_count,
       left(checksum, 12) AS checksum12
  FROM _prisma_migrations
 ORDER BY migration_name, started_at;

SELECT 'migrations_vs_baseline' AS probe, coalesce(e.name, m.migration_name) AS migration_name,
       CASE WHEN m.migration_name IS NULL THEN 'missing'
            WHEN e.name IS NULL THEN 'extra'
            WHEN NOT m.applied THEN 'not_applied'
            WHEN m.attempts > 1 THEN 'ok_after_retry'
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
  FULL JOIN (SELECT migration_name, count(*) AS attempts,
                    bool_or(finished_at IS NOT NULL AND rolled_back_at IS NULL) AS applied
               FROM _prisma_migrations GROUP BY migration_name) m ON m.migration_name = e.name
 ORDER BY 2;

SELECT 'tables' AS probe, c.relname AS table_name,
       (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint AS row_count,
       pg_total_relation_size(c.oid) AS total_bytes, c.relpersistence AS persistence,
       coalesce(array_to_string(c.reloptions, ','), '') AS reloptions
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
 ORDER BY 2;

SELECT 'columns' AS probe, table_name, ordinal_position, column_name, data_type, udt_name, is_nullable,
       coalesce(column_default, '') AS column_default, coalesce(character_maximum_length::text, '') AS max_length
  FROM information_schema.columns
 WHERE table_schema = 'public'
 ORDER BY table_name, ordinal_position;

SELECT 'enums' AS probe, t.typname AS enum_name, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS enum_values
  FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE n.nspname = 'public'
 GROUP BY t.typname
 ORDER BY 2;

SELECT 'indexes' AS probe, tablename, indexname, indexdef
  FROM pg_indexes
 WHERE schemaname = 'public'
 ORDER BY 2, 3;

SELECT 'constraints' AS probe, conrelid::regclass::text AS table_name, conname, contype,
       CASE WHEN convalidated THEN 'validated' ELSE 'not_valid' END AS validation, pg_get_constraintdef(oid) AS definition
  FROM pg_constraint
 WHERE connamespace = 'public'::regnamespace
 ORDER BY 2, 3;

SELECT 'sequences' AS probe, sequencename, data_type, last_value, increment_by
  FROM pg_sequences
 WHERE schemaname = 'public'
 ORDER BY 2;

-- A sequence behind max(id) would make the first insert after the restore collide (verify-counts checks it too).
SELECT 'sequence_vs_max' AS probe, c.relname AS table_name, a.attname AS column_name, s.seq AS sequence_name,
       ps.last_value,
       (xpath('/row/m/text()', query_to_xml(format('SELECT max(%I) AS m FROM %I.%I', a.attname, n.nspname, c.relname), false, true, '')))[1]::text::bigint AS max_value
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  CROSS JOIN LATERAL (SELECT pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) AS seq) s
  JOIN pg_sequences ps ON format('%I.%I', ps.schemaname, ps.sequencename)::regclass = s.seq::regclass
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND s.seq IS NOT NULL
 ORDER BY 2, 3;

SELECT 'extensions' AS probe, extname, extversion FROM pg_extension ORDER BY 2;

SELECT 'roles' AS probe, r.rolname AS role_name,
       concat_ws(' ', CASE WHEN r.rolcanlogin THEN 'login' END, CASE WHEN r.rolsuper THEN 'superuser' END,
                 CASE WHEN r.rolcreaterole THEN 'createrole' END, CASE WHEN r.rolcreatedb THEN 'createdb' END,
                 CASE WHEN r.rolbypassrls THEN 'bypassrls' END) AS attributes,
       coalesce((SELECT string_agg(g.rolname, ',' ORDER BY g.rolname) FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
                  WHERE m.member = r.oid), '') AS member_of
  FROM pg_roles r
 WHERE r.rolname !~ '^pg_'
 ORDER BY 2;

SELECT 'grants' AS probe, coalesce(g.rolname, 'PUBLIC') AS grantee, c.relname AS relation_name,
       string_agg(DISTINCT a.privilege_type, ',' ORDER BY a.privilege_type) AS privileges
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(c.relacl) a
  LEFT JOIN pg_roles g ON g.oid = a.grantee
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S') AND a.grantee <> c.relowner
 GROUP BY 2, 3
 ORDER BY 2, 3;

SELECT 'column_grants' AS probe, coalesce(g.rolname, 'PUBLIC') AS grantee, c.relname AS table_name, at.attname AS column_name,
       string_agg(DISTINCT a.privilege_type, ',' ORDER BY a.privilege_type) AS privileges
  FROM pg_attribute at
  JOIN pg_class c ON c.oid = at.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(at.attacl) a
  LEFT JOIN pg_roles g ON g.oid = a.grantee
 WHERE n.nspname = 'public' AND at.attnum > 0 AND NOT at.attisdropped AND at.attacl IS NOT NULL
 GROUP BY 2, 3, 4
 ORDER BY 2, 3, 4;

SELECT 'triggers' AS probe, tgrelid::regclass::text AS table_name, tgname, pg_get_triggerdef(oid) AS definition
  FROM pg_trigger
 WHERE NOT tgisinternal AND tgrelid IN (SELECT c.oid FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace)
 ORDER BY 2, 3;

SELECT 'views' AS probe, c.relname AS view_name, c.relkind AS kind
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')
 ORDER BY 2;

SELECT 'functions' AS probe, p.proname AS function_name, p.prokind AS kind, pg_get_function_identity_arguments(p.oid) AS arguments
  FROM pg_proc p
 WHERE p.pronamespace = 'public'::regnamespace
 ORDER BY 2, 4;

-- ── Data shape (columns of the 17 baseline migrations) ─────────────────────────────────────────────────────────────

SELECT 'users_shape' AS probe, count(*) AS users, count(*) FILTER (WHERE "isActive") AS active,
       count(*) FILTER (WHERE role = 'ADMIN') AS admins, count(*) FILTER (WHERE onboarded) AS onboarded,
       count(*) FILTER (WHERE "subscriptionId" IS NOT NULL) AS with_subscription,
       -- the old database's provider customer column (pre-move schema): counted only; the new site maps it to nothing
       count(*) FILTER (WHERE "dodoCustomerId" IS NOT NULL) AS with_billing_customer,
       count(*) FILTER (WHERE "trialStartedAt" IS NOT NULL) AS trials_started,
       count(*) FILTER (WHERE "googleId" LIKE 'system:%') AS system_prefixed,
       count(*) FILTER (WHERE email IS NULL OR email = '') AS empty_email,
       count(*) FILTER (WHERE name IS NULL OR name = '') AS empty_name,
       count(DISTINCT lower(email)) AS distinct_emails_ci
  FROM users;

SELECT 'admins' AS probe, "referenceId", code, "createdAt"
  FROM users
 WHERE role = 'ADMIN'
 ORDER BY id;

SELECT 'subscriptions' AS probe, coalesce("subscriptionStatus", '(null)') AS status,
       coalesce("subscriptionProductId", '(null)') AS product, coalesce(plan, '(null)') AS plan_name,
       coalesce("planInterval", '(null)') AS plan_interval, count(*) AS users,
       count(*) FILTER (WHERE "cancelAtPeriodEnd") AS cancel_at_period_end,
       count(*) FILTER (WHERE "currentPeriodEnd" < now()) AS period_ended
  FROM users
 GROUP BY 2, 3, 4, 5
 ORDER BY 2, 3;

SELECT 'system_users' AS probe, "referenceId", code, "googleId" LIKE 'system:%' AS system_prefixed_flag,
       CASE WHEN "isActive" THEN 'active' ELSE 'inactive' END AS state
  FROM users
 WHERE code IN ('CHESS_BOT_001', 'DEMO_PLAYER_001') OR "googleId" LIKE 'system:%' OR "googleId" = 'bot_system_user'
 ORDER BY id;

SELECT 'duplicates' AS probe, 'users.lower(email)' AS key_name, count(*) AS duplicated_keys
  FROM (SELECT lower(email) FROM users GROUP BY 1 HAVING count(*) > 1) d
UNION ALL
SELECT 'duplicates', 'users.googleId', count(*) FROM (SELECT "googleId" FROM users GROUP BY 1 HAVING count(*) > 1) d
UNION ALL
SELECT 'duplicates', 'users.code', count(*) FROM (SELECT code FROM users GROUP BY 1 HAVING count(*) > 1) d
UNION ALL
SELECT 'duplicates', 'legends.lower(name)', count(*) FROM (SELECT lower(name) FROM legends GROUP BY 1 HAVING count(*) > 1) d
UNION ALL
SELECT 'duplicates', 'openings.(eco,name)', count(*) FROM (SELECT eco, name FROM openings GROUP BY 1, 2 HAVING count(*) > 1) d
UNION ALL
SELECT 'duplicates', 'openings.fen', count(*) FROM (SELECT fen FROM openings GROUP BY 1 HAVING count(*) > 1) d
UNION ALL
SELECT 'duplicates', 'chess_com_profiles.userId', count(*) FROM (SELECT "userId" FROM chess_com_profiles GROUP BY 1 HAVING count(*) > 1) d
UNION ALL
SELECT 'duplicates', 'chess_com_profiles.lower(chessComHandle)', count(*)
  FROM (SELECT lower("chessComHandle") FROM chess_com_profiles GROUP BY 1 HAVING count(*) > 1) d
UNION ALL
SELECT 'duplicates', 'tournament_participants.(tournamentId,userId)', count(*)
  FROM (SELECT "tournamentId", "userId" FROM tournament_participants GROUP BY 1, 2 HAVING count(*) > 1) d
UNION ALL
SELECT 'duplicates', 'user_stats.userId', count(*) FROM (SELECT "userId" FROM user_stats GROUP BY 1 HAVING count(*) > 1) d;

SELECT 'games_status' AS probe, status::text AS status, coalesce(result::text, '(null)') AS result, count(*) AS games,
       count(*) FILTER (WHERE "completedAt" IS NULL) AS no_completed_at,
       count(*) FILTER (WHERE "gameData" IS NULL) AS no_game_data,
       count(*) FILTER (WHERE "opponentId" IS NULL) AS no_opponent,
       count(*) FILTER (WHERE "tournamentId" IS NOT NULL) AS in_tournament,
       count(*) FILTER (WHERE "startingFen" IS NULL OR "startingFen" = '') AS empty_starting_fen
  FROM games
 GROUP BY 2, 3
 ORDER BY 2, 3;

-- B1/B2 (play columns) inputs: mode, end method, colours and move history in gameData.
SELECT 'games_gamedata' AS probe, coalesce("gameData"->>'gameMode', '(none)') AS game_mode,
       coalesce("gameData"->>'method', '(none)') AS end_method, count(*) AS games,
       count(*) FILTER (WHERE jsonb_typeof("gameData"->'moveHistory') = 'array') AS with_history,
       coalesce(max(CASE WHEN jsonb_typeof("gameData"->'moveHistory') = 'array' THEN jsonb_array_length("gameData"->'moveHistory') END), 0) AS max_plies,
       count(*) FILTER (WHERE "gameData"->>'creatorColor' IS NULL AND "gameData"->>'playerColor' IS NULL) AS no_colour,
       count(*) FILTER (WHERE "gameData" ? 'traceContext') AS with_trace_context
  FROM games
 WHERE status = 'COMPLETED'
 GROUP BY 2, 3
 ORDER BY 2, 3;

-- Orphans: a dropped or never-validated foreign key on the old site (drift) shows up here.
SELECT 'orphans' AS probe, 'games.creatorId' AS reference, count(*) AS rows_without_parent
  FROM games g WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = g."creatorId")
UNION ALL
SELECT 'orphans', 'games.opponentId', count(*) FROM games g
 WHERE g."opponentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = g."opponentId")
UNION ALL
SELECT 'orphans', 'games.winnerId', count(*) FROM games g
 WHERE g."winnerId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = g."winnerId")
UNION ALL
SELECT 'orphans', 'games.tournamentId', count(*) FROM games g
 WHERE g."tournamentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tournaments t WHERE t.id = g."tournamentId")
UNION ALL
SELECT 'orphans', 'games.chessPositionId', count(*) FROM games g
 WHERE g."chessPositionId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM chess_positions p WHERE p.id = g."chessPositionId")
UNION ALL
SELECT 'orphans', 'games.openingId', count(*) FROM games g
 WHERE g."openingId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM openings o WHERE o.id = g."openingId")
UNION ALL
SELECT 'orphans', 'user_stats.userId', count(*) FROM user_stats s WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s."userId")
UNION ALL
SELECT 'orphans', 'chess_com_profiles.userId', count(*) FROM chess_com_profiles p
 WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p."userId")
UNION ALL
SELECT 'orphans', 'tournaments.createdByUserId', count(*) FROM tournaments t
 WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = t."createdByUserId")
UNION ALL
SELECT 'orphans', 'tournament_participants.tournamentId', count(*) FROM tournament_participants p
 WHERE NOT EXISTS (SELECT 1 FROM tournaments t WHERE t.id = p."tournamentId")
UNION ALL
SELECT 'orphans', 'tournament_participants.userId', count(*) FROM tournament_participants p
 WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p."userId")
UNION ALL
SELECT 'orphans', 'chess_positions.whitePlayerId', count(*) FROM chess_positions p
 WHERE p."whitePlayerId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM legends l WHERE l.id = p."whitePlayerId")
UNION ALL
SELECT 'orphans', 'chess_positions.blackPlayerId', count(*) FROM chess_positions p
 WHERE p."blackPlayerId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM legends l WHERE l.id = p."blackPlayerId")
UNION ALL
SELECT 'orphans', 'matchmaking_queue.userId', count(*) FROM matchmaking_queue q
 WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = q."userId");

-- Catalogue (B3 slugs, B4 explanations to R2; legend position audio stays).
SELECT 'catalogue' AS probe, 'legends' AS catalogue, count(*) AS total_rows, count(*) FILTER (WHERE "isActive") AS active_rows,
       count(*) FILTER (WHERE "isVisible") AS visible_rows, 0::bigint AS with_explanation, 0::bigint AS with_audio
  FROM legends
UNION ALL
SELECT 'catalogue', 'openings', count(*), count(*) FILTER (WHERE "isActive"), 0,
       count(*) FILTER (WHERE explanation IS NOT NULL), count(*) FILTER (WHERE "explanationAudioUrl" IS NOT NULL)
  FROM openings
UNION ALL
SELECT 'catalogue', 'chess_positions', count(*), count(*) FILTER (WHERE "isActive"), count(*) FILTER (WHERE featured),
       count(*) FILTER (WHERE explanation IS NOT NULL), count(*) FILTER (WHERE "explanationAudioUrl" IS NOT NULL)
  FROM chess_positions;

SELECT 'tournaments' AS probe, status::text AS status, mode::text AS mode, count(*) AS tournaments,
       coalesce(sum((SELECT count(*) FROM tournament_participants p WHERE p."tournamentId" = t.id)), 0) AS participants,
       count(*) FILTER (WHERE "completedAt" IS NULL AND status = 'COMPLETED') AS completed_without_time
  FROM tournaments t
 GROUP BY 2, 3
 ORDER BY 2, 3;

SELECT 'linked_profiles' AS probe, count(*) AS chess_com_profiles, count(DISTINCT "userId") AS users_linked,
       count(*) FILTER (WHERE "chessComHandle" IS NULL OR "chessComHandle" = '') AS empty_handle,
       min("lastSyncedAt") AS oldest_sync, max("lastSyncedAt") AS newest_sync
  FROM chess_com_profiles;

-- C2 precondition input (matchmaking_queue is not copied: plan §6.4).
SELECT 'matchmaking' AS probe, status::text AS status, count(*) AS entries, max("createdAt") AS newest
  FROM matchmaking_queue
 GROUP BY 2
 ORDER BY 2;

SELECT 'user_stats' AS probe, count(*) AS rows_total, (SELECT count(*) FROM users) AS users,
       coalesce(sum("totalGamesPlayed"), 0) AS games_played_sum,
       (SELECT count(*) FROM games WHERE status = 'COMPLETED') AS completed_games
  FROM user_stats;

SELECT 'time_range' AS probe, 'users' AS table_name, min("createdAt") AS oldest, max("createdAt") AS newest FROM users
UNION ALL
SELECT 'time_range', 'games', min("createdAt"), max("createdAt") FROM games
UNION ALL
SELECT 'time_range', 'tournaments', min("createdAt"), max("createdAt") FROM tournaments;
