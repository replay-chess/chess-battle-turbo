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
// keeps its row. With REVIEW_LLM_TEXT off the extension adds no statement (boot.ts configures it), so a build with P7
// queues nothing new until the owner turns the switch on. After the commit, boot.ts wakes the I/O lane.
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { num, stmt, type Row, type Statement } from "../../db/client";
import { REVIEW_PROMPT_VERSION } from "../../prompts/review-system-v1";
import { NOW } from "../../queue/claim";
import type { FinalBatchContext, FinalBatchExtension, FinalBatchSink } from "./types";

let enqueueOn = false;

/** Boot: REVIEW_LLM_TEXT (CoachSettings.reviewLlmText). Off → the extension adds no statement. Returns the old value. */
export function configureReviewTextEnqueue(on: boolean): boolean {
  const previous = enqueueOn;
  enqueueOn = on;
  return previous;
}

export function reviewTextEnqueueStatement(ctx: FinalBatchContext): Statement | null {
  const sides = ctx.members.filter((m) => ctx.memberSides.includes(m.color));
  if (sides.length === 0) return null;
  return stmt(
    `WITH due AS (
  SELECT 1 FROM jobs a
   WHERE a.kind = 'ANALYZE_GAME' AND a."gameId" = $1::bigint AND a.status = 'RUNNING' AND a.priority >= $3::smallint
   LIMIT 1
), q AS (
  INSERT INTO jobs (kind, "dedupeKey", priority, "fairSeq", payload, "userId", "gameId", "runAt", "maxAttempts", "createdAt")
  SELECT 'REVIEW_TEXT', 'review_text:' || $1::bigint || ':' || s.color || ':v' || $2::int, $3::smallint, 0,
         jsonb_build_object('v', 1, 'gameId', $1::bigint::text, 'color', s.color, 'promptVersion', $2::int, 'llm', true),
         s.uid, $1::bigint, ${NOW}, $4::smallint, ${NOW}
    FROM unnest($5::text[], $6::bigint[]) AS s(color, uid)
   WHERE EXISTS (SELECT 1 FROM due)
  ON CONFLICT ("dedupeKey") DO NOTHING
  RETURNING 1
)
SELECT (SELECT count(*) FROM q)::int AS queued`,
    [
      ctx.gameId,
      REVIEW_PROMPT_VERSION,
      JOB_PRIORITY.GAME_ENDED,
      JOB_MAX_ATTEMPTS.REVIEW_TEXT,
      sides.map((m) => m.color),
      sides.map((m) => m.userId),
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
    const queued = num(rows[0]?.[0]?.queued ?? 0);
    if (queued > 0) sink.telemetry.metric("count", "worker.review_text.queued", queued, { source: "analysis" });
  },
};
