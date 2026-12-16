// P7's final-batch extension (phase-07 plan §7.8 trigger (a), D24): when an analysis that someone is waiting for
// finishes, its REVIEW_TEXT jobs are queued in the SAME transaction that writes the analysis and the template review,
// so the text job exists exactly when the template does and never without it.
//
// "Someone is waiting" = the ANALYZE_GAME job that is finishing runs at priority ≥ JOB_PRIORITY.GAME_ENDED (a live game
// just ended, or a member opened the review: USER_OPENED). Backlog analyses (imports, the backfill) and regrades queue
// nothing: their text is written when the review is opened (the web's lazy enqueue, D24). The priority is read from the
// job row itself inside the statement (the job is RUNNING under this batch's lock guard until the DONE that follows),
// so the extension needs nothing the context does not carry.
//
// One row per member side with a review in this batch: dedupe key `review_text:<gameId>:<color>:v<pv>`, priority
// GAME_ENDED, payload `{v:1, gameId, color, promptVersion, llm: true}` (a live completion relies on the worker's
// REVIEW_LLM_TEXT gate alone, §7.8 "Worker gate"). ON CONFLICT DO NOTHING: an earlier enqueue (the web, a backfill)
// keeps its row.
//
// FIX-3 (verify-3 B1): text is a member feature and costs money, so a side is queued only when its member is ENTITLED
// now (packages/db/src/billing/entitled-sql.ts, the web's `isEntitled` in SQL, as the backfill already filters) and
// their background review-text budget is not spent (`coach_review_text_days`: this UTC day's attempts < perDay, this
// UTC month's attempts < perMonth and cost < costMicroUsdPerMonth; @repo/contracts/limits REVIEW_TEXT_LIMITS with the
// worker's env overrides). The worker re-checks both when the job runs (an atomic reservation), so neither a non-member's
// script of short bot games nor a backlog can spend past the budget. The statement also reports the sides it skipped
// (`notEntitled`, `capped`) for the metrics. With REVIEW_LLM_TEXT off the extension adds no statement (boot.ts configures it), so a build with P7
// queues nothing new until the owner turns the switch on. After the commit, boot.ts wakes the I/O lane.
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { REVIEW_TEXT_LIMITS, type ReviewTextLimits } from "@repo/contracts/limits";
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { num, stmt, type Row, type Statement } from "../../db/client";
import { REVIEW_PROMPT_VERSION } from "../../prompts/review-system-v2";
import { NOW } from "../../queue/claim";
import type { FinalBatchContext, FinalBatchExtension, FinalBatchSink } from "./types";

let enqueueOn = false;
let budget: ReviewTextLimits = REVIEW_TEXT_LIMITS;

/**
 * Boot: REVIEW_LLM_TEXT (CoachSettings.reviewLlmText) and the review-text budget (CoachSettings.reviewTextLimits).
 * Off → the extension adds no statement. Returns the old switch value.
 */
export function configureReviewTextEnqueue(on: boolean, limits: ReviewTextLimits = REVIEW_TEXT_LIMITS): boolean {
  const previous = enqueueOn;
  enqueueOn = on;
  budget = limits;
  return previous;
}

/**
 * The SQL predicate "this member's review-text budget is spent" over `coach_review_text_days` for the member id
 * expression `uid` (this UTC day's attempts ≥ $day, this UTC month's attempts ≥ $month or cost ≥ $cost). Shared with
 * the job's run-time check (jobs/review-text.ts) so enqueue and run read the same rule.
 */
export function reviewTextCappedSql(uid: string, p: { day: string; month: string; cost: string }): string {
  return `EXISTS (
    SELECT 1 FROM (SELECT COALESCE(sum(d.texts) FILTER (WHERE d.day = (${NOW})::date), 0) AS today,
                          COALESCE(sum(d.texts), 0) AS month, COALESCE(sum(d."costMicroUsd"), 0) AS cost
                     FROM coach_review_text_days d
                    WHERE d."userId" = ${uid} AND d.day >= date_trunc('month', ${NOW})::date AND d.day <= (${NOW})::date) b
     WHERE b.today >= ${p.day} OR b.month >= ${p.month} OR b.cost >= ${p.cost})`;
}

export function reviewTextEnqueueStatement(ctx: FinalBatchContext, limits: ReviewTextLimits = budget): Statement | null {
  const sides = ctx.members.filter((m) => ctx.memberSides.includes(m.color));
  if (sides.length === 0) return null;
  return stmt(
    `WITH due AS (
  SELECT 1 FROM jobs a
   WHERE a.kind = 'ANALYZE_GAME' AND a."gameId" = $1::bigint AND a.status = 'RUNNING' AND a.priority >= $3::smallint
   LIMIT 1
), s AS (
  SELECT x.color, x.uid,
         COALESCE((SELECT ${entitledSqlText("u")} FROM users u WHERE u.id = x.uid), false) AS entitled,
         ${reviewTextCappedSql("x.uid", { day: "$7::int", month: "$8::int", cost: "$9::bigint" })} AS capped
    FROM unnest($5::text[], $6::bigint[]) AS x(color, uid)
), q AS (
  INSERT INTO jobs (kind, "dedupeKey", priority, "fairSeq", payload, "userId", "gameId", "runAt", "maxAttempts", "createdAt")
  SELECT 'REVIEW_TEXT', 'review_text:' || $1::bigint || ':' || s.color || ':v' || $2::int, $3::smallint, 0,
         jsonb_build_object('v', 1, 'gameId', $1::bigint::text, 'color', s.color, 'promptVersion', $2::int, 'llm', true),
         s.uid, $1::bigint, ${NOW}, $4::smallint, ${NOW}
    FROM s
   WHERE EXISTS (SELECT 1 FROM due) AND s.entitled AND NOT s.capped
  ON CONFLICT ("dedupeKey") DO NOTHING
  RETURNING 1
), server AS (
  -- Round 8 (run 6: an imported game still showed the old template): every other entitled member side (a backlog
  -- analysis such as an import, a member over the model budget) gets the server's own
  -- text at once, which needs no model call (llm:false: the worker's server-composed review, status TEMPLATE); the
  -- model refines it later when the review is opened and the text is due (the web's lazy enqueue revives a gate TEMPLATE).
  INSERT INTO jobs (kind, "dedupeKey", priority, "fairSeq", payload, "userId", "gameId", "runAt", "maxAttempts", "createdAt")
  SELECT 'REVIEW_TEXT', 'review_text:' || $1::bigint || ':' || s.color || ':v' || $2::int, $10::smallint, 0,
         jsonb_build_object('v', 1, 'gameId', $1::bigint::text, 'color', s.color, 'promptVersion', $2::int, 'llm', false),
         s.uid, $1::bigint, ${NOW}, $4::smallint, ${NOW}
    FROM s
   WHERE s.entitled AND NOT (EXISTS (SELECT 1 FROM due) AND NOT s.capped)
  ON CONFLICT ("dedupeKey") DO NOTHING
  RETURNING 1
)
SELECT (SELECT count(*) FROM q)::int AS queued, (SELECT count(*) FROM server)::int AS "serverText",
       CASE WHEN EXISTS (SELECT 1 FROM due) THEN (SELECT count(*) FROM s WHERE NOT s.entitled) ELSE 0 END::int AS "notEntitled",
       CASE WHEN EXISTS (SELECT 1 FROM due) THEN (SELECT count(*) FROM s WHERE s.entitled AND s.capped) ELSE 0 END::int AS capped`,
    [
      ctx.gameId,
      REVIEW_PROMPT_VERSION,
      JOB_PRIORITY.GAME_ENDED,
      JOB_MAX_ATTEMPTS.REVIEW_TEXT,
      sides.map((m) => m.color),
      sides.map((m) => m.userId),
      limits.perDay,
      limits.perMonth,
      limits.costMicroUsdPerMonth,
      JOB_PRIORITY.BACKLOG,
    ],
  );
}

export const p07ReviewTextExtension: FinalBatchExtension = {
  id: "p07-review-text",
  statements(ctx: FinalBatchContext): Statement[] {
    if (!enqueueOn || ctx.regrade) return [];
    const s = reviewTextEnqueueStatement(ctx);
    return s ? [s] : [];
  },
  committed(_ctx: FinalBatchContext, rows: readonly Row[][], sink: FinalBatchSink): void {
    const row = rows[0]?.[0];
    const queued = num(row?.queued ?? 0);
    if (queued > 0) sink.telemetry.metric("count", "worker.review_text.queued", queued, { source: "analysis" });
    const notEntitled = num(row?.notEntitled ?? 0);
    if (notEntitled > 0) sink.telemetry.metric("count", "worker.review_text.skipped", notEntitled, { source: "analysis", reason: "not_entitled" });
    const capped = num(row?.capped ?? 0);
    if (capped > 0) sink.telemetry.metric("count", "worker.review_text.skipped", capped, { source: "analysis", reason: "member_cap" });
  },
};
