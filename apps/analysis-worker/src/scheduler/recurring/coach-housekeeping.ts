// HOUSEKEEPING slice (phase-07 plan §7.8 "HOUSEKEEPING (P3; extended)", D6, task E3): the coach tables' daily care.
//
//   statements()  (1) coach_messages older than 180 days, the first batch of 5,000 (`coach_messages_created_brin` serves
//                     the createdAt range) in HOUSEKEEPING's one batch; `after()` sends further batches only while
//                     they come back full (a backlog), until the slice's time is spent; what is left goes tomorrow;
//                 (2) coach_usage_days / coach_spend_days / coach_review_text_days (M7b) rows older than 400 days;
//                 (3) the backstop sweep: a coach answer still STREAMING after 90 s → FAILED (CO-3 sweeps lazily; a
//                     killed function leaves its row behind, and the partial unique index would block the member's
//                     next question);
//                 (4) tomorrow's breaker budget (D6): LEAST(max, GREATEST(floor, perMember × entitled members)), the
//                     entitled count from packages/db/src/billing/entitled-sql.ts (the web's `isEntitled` in SQL), upserted
//                     on tomorrow's UTC day (the web reads today's row; a missing row means the floor);
//                 (5) FIX-3 (verify-3 M8): coach_threads left empty by the retention (no message, last message older
//                     than 180 days), at most 5,000 a day: the thread row (a game ref and timestamps) goes with its
//                     last message instead of staying forever. A thread emptied by after()'s backlog batches goes the
//                     next day.
//
// Only the columns replay_worker.p7.sql grants: coach_messages (id, "threadId", "userId", status, "createdAt"; UPDATE
// status; DELETE), coach_threads (id, "lastMessageAt"; DELETE), the counter tables (DELETE; coach_spend_days
// INSERT/UPDATE "budgetMicroUsd"), users' billing columns.
// Times are the database clock (NOW), never a client's. The budget settings come from the worker env
// (COACH_DAILY_BUDGET_FLOOR_USD, COACH_BUDGET_PER_MEMBER_USD, COACH_DAILY_BUDGET_MAX_USD; config/env.ts).
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { num, stmt, type Statement } from "../../db/client";
import { parseCoachSettings, type CoachSettings } from "../../config/env";
import { NOW } from "../../queue/claim";
import type { HousekeepingCtx, RecurringSlice } from "./types";

export const COACH_MESSAGE_KEEP_DAYS = 180;
export const COACH_COUNTERS_KEEP_DAYS = 400;
export const COACH_RETENTION_BATCH = 5_000;
/** An answer STREAMING longer than this is dead (CO-3's own deadline is 45 s). */
export const COACH_STREAMING_STALE_SEC = 90;
/** after() stops starting new retention batches after this long (the slice's limit is 60 s). */
export const COACH_RETENTION_BUDGET_MS = 45_000;
/** At most this many retention batches a day (100,000 rows). */
export const COACH_RETENTION_MAX_BATCHES = 20;

export type CoachBudget = CoachSettings["budget"];

export function retentionStatement(batch = COACH_RETENTION_BATCH): Statement {
  return stmt(
    `WITH d AS (
  DELETE FROM coach_messages
   WHERE id IN (SELECT id FROM coach_messages
                 WHERE "createdAt" < ${NOW} - ($1::int * interval '1 day')
                 LIMIT $2)
  RETURNING 1
)
SELECT count(*)::int AS deleted FROM d`,
    [COACH_MESSAGE_KEEP_DAYS, batch],
  );
}

export function pruneCountersStatements(): Statement[] {
  const one = (table: "coach_usage_days" | "coach_spend_days" | "coach_review_text_days") =>
    stmt(
      `WITH d AS (DELETE FROM ${table} WHERE day < (${NOW})::date - $1::int RETURNING 1)
SELECT count(*)::int AS deleted FROM d`,
      [COACH_COUNTERS_KEEP_DAYS],
    );
  return [one("coach_usage_days"), one("coach_spend_days"), one("coach_review_text_days")];
}

/** (5) Threads the retention emptied: no message left and the last one older than COACH_MESSAGE_KEEP_DAYS. */
export function emptyThreadsStatement(batch = COACH_RETENTION_BATCH): Statement {
  return stmt(
    `WITH d AS (
  DELETE FROM coach_threads
   WHERE id IN (SELECT t.id FROM coach_threads t
                 WHERE t."lastMessageAt" < ${NOW} - ($1::int * interval '1 day')
                   AND NOT EXISTS (SELECT 1 FROM coach_messages m WHERE m."threadId" = t.id)
                 LIMIT $2)
  RETURNING 1
)
SELECT count(*)::int AS deleted FROM d`,
    [COACH_MESSAGE_KEEP_DAYS, batch],
  );
}

export function staleStreamingStatement(): Statement {
  return stmt(
    `WITH s AS (
  UPDATE coach_messages SET status = 'FAILED'
   WHERE status = 'STREAMING' AND "createdAt" < ${NOW} - ($1::int * interval '1 second')
  RETURNING 1
)
SELECT count(*)::int AS failed FROM s`,
    [COACH_STREAMING_STALE_SEC],
  );
}

/** The budget for `entitled` members (µUSD): LEAST(max, GREATEST(floor, perMember × entitled)). Pure twin of the SQL. */
export function budgetFor(entitled: number, b: CoachBudget): number {
  const scaled = Math.max(b.floorMicroUsd, b.perMemberMicroUsd * Math.max(0, entitled));
  return b.maxMicroUsd === null ? scaled : Math.min(b.maxMicroUsd, scaled);
}

export function tomorrowBudgetStatement(b: CoachBudget): Statement {
  return stmt(
    `WITH e AS (SELECT count(*)::bigint AS n FROM users u WHERE ${entitledSqlText("u")}),
b AS (
  INSERT INTO coach_spend_days (day, "budgetMicroUsd")
  SELECT (${NOW})::date + 1, LEAST(COALESCE($3::bigint, 9223372036854775807), GREATEST($1::bigint, $2::bigint * e.n)) FROM e
  ON CONFLICT (day) DO UPDATE SET "budgetMicroUsd" = EXCLUDED."budgetMicroUsd"
  RETURNING "budgetMicroUsd", to_char(day, 'YYYY-MM-DD') AS day
)
SELECT b."budgetMicroUsd"::text AS budget, b.day, (SELECT n FROM e)::int AS entitled FROM b`,
    [b.floorMicroUsd, b.perMemberMicroUsd, b.maxMicroUsd],
  );
}

/** Further retention batches while the last one came back full (a backlog), within the time budget. */
export async function drainRetention(ctx: HousekeepingCtx, first: number): Promise<number> {
  const start = ctx.clock.now();
  let deleted = first;
  let last = first;
  for (let i = 1; i < COACH_RETENTION_MAX_BATCHES && last >= COACH_RETENTION_BATCH; i++) {
    if (ctx.signal.aborted || ctx.clock.now() - start > COACH_RETENTION_BUDGET_MS) break;
    const rows = await ctx.db.query(retentionStatement());
    last = num(rows[0]?.deleted ?? 0);
    deleted += last;
  }
  return deleted;
}

let fromEnv: CoachBudget | null = null;
/** The budget settings of this process's env (parsed once; boot already refused a bad value). */
function envBudget(): CoachBudget {
  fromEnv ??= parseCoachSettings({ ...process.env, REVIEW_LLM_TEXT: "off" }, "local").budget;
  return fromEnv;
}

/** The slice; `budget` overrides the env's settings (tests). */
export function coachHousekeeping(budget?: () => CoachBudget): RecurringSlice {
  const settings = budget ?? envBudget;
  return {
    id: "coach-housekeeping",
    statements: () => [retentionStatement(), ...pruneCountersStatements(), staleStreamingStatement(), tomorrowBudgetStatement(settings()), emptyThreadsStatement()],
    async after(ctx, [retained, usage, spend, reviewText, stale, budget, threads]) {
      const deleted = await drainRetention(ctx, num(retained?.[0]?.deleted ?? 0));
      const b = budget?.[0];
      ctx.log.info("coach housekeeping", {
        messagesDeleted: deleted,
        usageDaysDeleted: num(usage?.[0]?.deleted ?? 0),
        spendDaysDeleted: num(spend?.[0]?.deleted ?? 0),
        reviewTextDaysDeleted: num(reviewText?.[0]?.deleted ?? 0),
        emptyThreadsDeleted: num(threads?.[0]?.deleted ?? 0),
        streamingFailed: num(stale?.[0]?.failed ?? 0),
        budgetDay: b?.day ?? null,
        budgetMicroUsd: b ? Number(b.budget) : null,
        entitledMembers: b ? num(b.entitled) : null,
      });
    },
  };
}
