-- replay_worker grants for M7 (phase-07 plan 7.7, 7.8, 8.8, 8.9, 11.3): the REVIEW_TEXT job on the I/O lane and the
-- coach slice of the daily HOUSEKEEPING. Run it after replay_worker.sql (which creates the role and the P3 grants),
-- replay_worker.p4.sql and replay_worker.p5.sql, and after `prisma migrate deploy` has applied M7
-- (20261118070000_m7_coach) and M7b (20261201000000_m7b_coach_review_text_budget), on the Neon `dev` branch or a local/CI Postgres; P13 repeats it on production. Never on
-- shy-morning-50748774.
--
--   psql "$OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -f packages/db/scripts/roles/replay_worker.p7.sql
--
-- Guarded: without a replay_worker role it changes nothing and says so. Idempotent. Least privilege, as P3-P5's files:
--   * coach_messages: never the question text, the answer or the member's notes. SELECT on the columns the two
--     housekeeping statements read (id, "threadId", "userId", status, "createdAt"), UPDATE (status) for the STREAMING
--     > 90 s → FAILED sweep, DELETE for the 180-day retention (batches of 5,000 through the BRIN). No INSERT;
--   * coach_threads (FIX-3, verify-3 M8): SELECT (id, "lastMessageAt") and DELETE only, for the retention's second
--     step (a thread whose last message is older than 180 days and that has no message left goes); never the subject
--     (game ref), the reference id or the game id;
--   * coach_usage_days: SELECT and DELETE for the 400-day prune only. Since M7b (FIX-3, verify-3 S3) REVIEW_TEXT no
--     longer charges the member's chat meter, so the worker writes no column of it (the web's hint charge stays);
--   * coach_review_text_days (M7b, verify-3 B1/S3): the background review text's own budget per member and UTC day:
--     SELECT, INSERT, UPDATE (the reservation upsert before a model call, the cost upsert at commit), DELETE (the
--     400-day prune);
--   * coach_spend_days: the breaker read, the "bgCostMicroUsd" upsert and tomorrow's "budgetMicroUsd" row (INSERT and
--     UPDATE of those columns only), DELETE for the 400-day prune; never the chat cost or the answer count;
--   * player_reviews: the review text through packages/db/src/review-text.ts (content, "textStatus", model,
--     "promptVersion", "updatedAt"): re-stated here, P3's replay_worker.sql already grants the table;
--   * mistakes: texts and "textVerifiedAt" for this game's bank items (P5's shape MistakeTextV1): re-stated here,
--     replay_worker.p5.sql already grants UPDATE on the table;
--   * users: the entitled-member count (packages/db/src/billing/entitled-sql.ts) and the local day read
--     "subscriptionStatus", "cancelAtPeriodEnd", "currentPeriodEnd" and "timeZone": replay_worker.p4.sql's grant.
-- replay_worker.sql's "DELETE only on …" check predates the per-phase prunes (P5's training_sessions, these three
-- tables) and lists P3's tables only; the checks below cover the M7 ones.

\set ON_ERROR_STOP on
\set QUIET on

SELECT current_database() AS target_db, current_user AS owner_role \gset
\echo 'target database:' :target_db ' owner role:' :owner_role

SELECT to_regclass('public.coach_messages') IS NOT NULL AND to_regclass('public.coach_usage_days') IS NOT NULL
       AND to_regclass('public.coach_spend_days') IS NOT NULL
       AND to_regclass('public.coach_review_text_days') IS NOT NULL AS m7_applied \gset
\if :m7_applied
\else
  DO $$ BEGIN RAISE EXCEPTION 'M7/M7b are not applied on this database: run prisma migrate deploy first'; END $$;
\endif

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'replay_worker') AS role_ready \gset
\if :role_ready

-- HOUSEKEEPING (scheduler/recurring/coach-housekeeping.ts). A table-wide grant of an earlier run is revoked first.
REVOKE SELECT, INSERT, UPDATE ON coach_messages FROM replay_worker;
GRANT SELECT (id, "threadId", "userId", status, "createdAt") ON coach_messages TO replay_worker;
GRANT UPDATE (status) ON coach_messages TO replay_worker;
GRANT DELETE ON coach_messages TO replay_worker;
REVOKE ALL ON coach_threads FROM replay_worker;
GRANT SELECT (id, "lastMessageAt"), DELETE ON coach_threads TO replay_worker;

-- REVIEW_TEXT's background cost (plan 7.8) and the prunes / tomorrow's budget row.
REVOKE INSERT, UPDATE ON coach_usage_days, coach_spend_days FROM replay_worker;
GRANT SELECT, DELETE ON coach_usage_days, coach_spend_days TO replay_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON coach_review_text_days TO replay_worker;
GRANT INSERT (day, "bgCostMicroUsd", "budgetMicroUsd"), UPDATE ("bgCostMicroUsd", "budgetMicroUsd") ON coach_spend_days TO replay_worker;

-- REVIEW_TEXT's writes (review-text.ts and P5's mistakes.texts), re-stated.
GRANT SELECT, UPDATE (content, "textStatus", model, "promptVersion", "updatedAt") ON player_reviews TO replay_worker;
GRANT UPDATE (texts, "textVerifiedAt") ON mistakes TO replay_worker;

\set QUIET off
SELECT check_name, ok FROM (
  SELECT 'housekeeping on coach_messages: retention DELETE, status sweep, the five columns it reads' AS check_name,
         has_table_privilege('replay_worker', 'public.coach_messages', 'DELETE')
         AND has_column_privilege('replay_worker', 'public.coach_messages', 'status', 'UPDATE')
         AND has_column_privilege('replay_worker', 'public.coach_messages', 'createdAt', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.coach_messages', 'userId', 'SELECT') AS ok
  UNION ALL
  SELECT 'never reads or writes coach text (question, sentences, fallback, notes), never inserts a message',
         NOT has_column_privilege('replay_worker', 'public.coach_messages', 'text', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.coach_messages', 'sentences', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.coach_messages', 'ratingNote', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.coach_messages', 'sentences', 'UPDATE')
         AND NOT has_table_privilege('replay_worker', 'public.coach_messages', 'INSERT')
  UNION ALL
  SELECT 'coach_threads: deletes empty expired threads by (id, lastMessageAt) only, never the subject',
         has_table_privilege('replay_worker', 'public.coach_threads', 'DELETE')
         AND has_column_privilege('replay_worker', 'public.coach_threads', 'lastMessageAt', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.coach_threads', 'subjectKey', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.coach_threads', 'referenceId', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.coach_threads', 'gameId', 'SELECT')
         AND NOT has_table_privilege('replay_worker', 'public.coach_threads', 'INSERT, UPDATE')
  UNION ALL
  SELECT 'meters: the review-text budget, bgCost on the breaker row, tomorrow''s budget, the 400-day prune; never the member''s chat meter',
         has_table_privilege('replay_worker', 'public.coach_usage_days', 'SELECT, DELETE')
         AND has_table_privilege('replay_worker', 'public.coach_review_text_days', 'SELECT, INSERT, UPDATE, DELETE')
         AND NOT has_column_privilege('replay_worker', 'public.coach_usage_days', 'bgCostMicroUsd', 'UPDATE')
         AND NOT has_column_privilege('replay_worker', 'public.coach_usage_days', 'chatCostMicroUsd', 'UPDATE')
         AND NOT has_column_privilege('replay_worker', 'public.coach_usage_days', 'questions', 'UPDATE')
         AND has_table_privilege('replay_worker', 'public.coach_spend_days', 'SELECT, DELETE')
         AND has_column_privilege('replay_worker', 'public.coach_spend_days', 'budgetMicroUsd', 'INSERT, UPDATE')
         AND has_column_privilege('replay_worker', 'public.coach_spend_days', 'bgCostMicroUsd', 'INSERT, UPDATE')
         AND NOT has_column_privilege('replay_worker', 'public.coach_spend_days', 'chatCostMicroUsd', 'UPDATE')
         AND NOT has_column_privilege('replay_worker', 'public.coach_spend_days', 'answers', 'UPDATE')
  UNION ALL
  SELECT 'writes review text and bank texts',
         has_column_privilege('replay_worker', 'public.player_reviews', 'content', 'UPDATE')
         AND has_column_privilege('replay_worker', 'public.player_reviews', 'promptVersion', 'UPDATE')
         AND has_column_privilege('replay_worker', 'public.player_reviews', 'model', 'UPDATE')
         AND has_column_privilege('replay_worker', 'public.mistakes', 'texts', 'UPDATE')
         AND has_column_privilege('replay_worker', 'public.mistakes', 'textVerifiedAt', 'UPDATE')
  UNION ALL
  SELECT 'counts entitled members and reads the local day (P4 columns), never the billing identifiers',
         has_column_privilege('replay_worker', 'public.users', 'subscriptionStatus', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.users', 'cancelAtPeriodEnd', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.users', 'currentPeriodEnd', 'SELECT')
         AND has_column_privilege('replay_worker', 'public.users', 'timeZone', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.users', 'subscriptionId', 'SELECT')
         AND NOT has_column_privilege('replay_worker', 'public.users', 'email', 'SELECT')
) checks;

\else
  \echo 'replay_worker does not exist on this database: nothing changed'
\endif
