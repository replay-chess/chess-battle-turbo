// The review page's lazy REVIEW_TEXT enqueue (phase-07 plan §5.6, §7.8 trigger (b), D24; task E2).
//
// Only the review RSC page RENDER queues text, inside `after()`, when all of these hold:
//   1. the request is not a prefetch (`Next-Router-Prefetch: 1`, `Purpose: prefetch`, `Sec-Purpose: prefetch`): a
//      hover or viewport prefetch, a link preview or a crawler queues no paid work (AP-09);
//   2. the `review-llm-text` flag is on for the viewer (the page checks it);
//   3. the viewer is a player of the game (never an admin's support read) and their side's review has content (the
//      analysis is DONE; while it runs, the analysis's own final batch queues the text, p07-review-text.ts);
//   4. the text is due (plan §7.8 D24 rule 1): the stored text is older than REVIEW_TEXT_PROMPT_VERSION (never written
//      by P7, or by an older prompt), or its status is PENDING, or it is TEMPLATE at the current version (the worker's
//      gate wrote templates because the breaker was tripped, `REVIEW_LLM_TEXT` was off or the payload had `llm:false`).
//      A gate TEMPLATE is retried at most once per REVIEW_TEXT_TEMPLATE_RETRY_MS (its row's `updatedAt`) and never
//      while the coach breaker is tripped, so a breaker day does not re-queue on every open.
//      Text is never due while this side's job at the current version is terminal and would not be revived (a DONE
//      job that ran but could not write: the review was re-analysed under it, or the document was too large; a
//      FAILED or CANCELLED one): `raise` leaves such a row alone, so no job would run and "writing…" would show on
//      every open with nothing behind it. Only a due gate TEMPLATE revives its DONE row.
//   5. FIX-3 (verify-3 B1/S3): the member's background review-text budget is not spent (`coach_review_text_days`, the
//      same rule as the worker's: this UTC day's attempts < perDay, this UTC month's attempts < perMonth and cost <
//      costMicroUsdPerMonth; @repo/contracts/limits REVIEW_TEXT_LIMITS with COACH_LIMIT_REVIEW_TEXT_*). Over budget
//      nothing is queued (the review keeps its template, no "writing…"); the worker re-checks when a job runs.
// The A1 JSON GET never enqueues. Duplicates are absorbed by the dedupe key `review_text:<gameId>:<color>:v<pv>`
// (`raise`: a live row only gets the higher USER_OPENED priority; a DONE row stays DONE, except for a due gate
// TEMPLATE, whose DONE row is revived), and only a statement that inserted or raised a row kicks the worker's I/O lane
// (`review_text`, kinds ["REVIEW_TEXT"]).
//
// The page reads the decision (`reviewTextDecision`) while it renders, so it shows "writing…" only for a review that
// is really queued, and enqueues the target it read inside `after()` (`enqueueReviewTextFor`).
//
// Server code (like lib/services/analysis/enqueue.ts, no `server-only` marker, so the review reads that import the
// version stay unit-testable). REVIEW_TEXT_PROMPT_VERSION is the one constant of @repo/contracts/internal/jobs, which
// the worker's REVIEW_PROMPT_VERSION (apps/analysis-worker/src/prompts/review-system-v1.ts) also reads.
import { JOB_PRIORITY, REVIEW_TEXT_PROMPT_VERSION, reviewTextDedupeKey, type JobPriority } from "@repo/contracts/internal/jobs";
import { reviewTextBudgetReached, type ReviewTextLimits, type ReviewTextUsage } from "@repo/contracts/limits";
import { Prisma } from "@repo/db";
import { enqueueJobSql, type EnqueuedJob } from "@repo/db/jobs";
import type { GamesDb } from "@/lib/games/snapshot.server";
import { effectiveReviewTextLimits } from "@/lib/coach/limits.server";
import { kickWorker } from "@/lib/services/analysis/kick";

/** The prompt version the web asks for: the contracts' constant, which the worker's REVIEW_PROMPT_VERSION reads too. */
export { REVIEW_TEXT_PROMPT_VERSION };

type HeaderReader = { get(name: string): string | null };

/** Is this request a prefetch (router, browser speculation, link preview)? Such a request never enqueues. */
export function isPrefetchRequest(headers: HeaderReader): boolean {
  if (headers.get("next-router-prefetch") === "1") return true;
  if ((headers.get("purpose") ?? "").toLowerCase() === "prefetch") return true;
  return (headers.get("sec-purpose") ?? "").toLowerCase().includes("prefetch");
}

/** What the enqueue reads first: the viewer's own side of the game and its stored text. */
export type ReviewTextTarget = {
  gameId: bigint;
  color: "w" | "b";
  userId: bigint;
  analysisStatus: string;
  hasContent: boolean;
  textStatus: string | null;
  promptVersion: number | null;
  /** When the stored text was last written (player_reviews.updatedAt): a gate TEMPLATE is retried after a while. */
  textUpdatedAt: Date | null;
  /** This side's REVIEW_TEXT job at the current prompt version (by its dedupe key), or null when there is none. */
  jobStatus?: string | null;
  /** FIX-3: the member's review-text budget use (UTC day and month, `coach_review_text_days`); absent = none. */
  textBudget?: ReviewTextUsage | string | null;
};

const TERMINAL_JOB = new Set(["DONE", "FAILED", "CANCELLED"]);

/** How long a TEMPLATE the worker's gate wrote at the current prompt version stays before an open re-queues it. */
export const REVIEW_TEXT_TEMPLATE_RETRY_MS = 60 * 60_000;

export function reviewTextTargetSql(viewerId: bigint, ref: string): Prisma.Sql {
  return Prisma.sql`SELECT g.id AS "gameId", gp.color, gp."userId", g."analysisStatus"::text AS "analysisStatus",
       (pr.content IS NOT NULL) AS "hasContent", pr."textStatus", pr."promptVersion",
       pr."updatedAt" AS "textUpdatedAt",
       (SELECT j.status::text FROM jobs j
         WHERE j."dedupeKey" = 'review_text:' || g.id::text || ':' || gp.color::text || ':v' || ${REVIEW_TEXT_PROMPT_VERSION}::text) AS "jobStatus",
       (SELECT json_build_object('dayTexts', COALESCE(sum(d.texts) FILTER (WHERE d.day = (now() AT TIME ZONE 'UTC')::date), 0),
                                 'monthTexts', COALESCE(sum(d.texts), 0), 'monthCostMicroUsd', COALESCE(sum(d."costMicroUsd"), 0))
          FROM coach_review_text_days d
         WHERE d."userId" = gp."userId" AND d.day >= date_trunc('month', now() AT TIME ZONE 'UTC')::date
           AND d.day <= (now() AT TIME ZONE 'UTC')::date) AS "textBudget"
  FROM games g
  JOIN game_players gp ON gp."gameId" = g.id AND gp."userId" = ${viewerId}
  LEFT JOIN player_reviews pr ON pr."gameId" = gp."gameId" AND pr.color = gp.color
 WHERE g."referenceId" = ${ref}`;
}

export type ReviewTextDue = false | "version" | "pending" | "template_retry" | "server";

/** Is this a TEMPLATE the worker's gate wrote at the current prompt version (its DONE job row is revived)? */
function isGateTemplate(t: Pick<ReviewTextTarget, "textStatus" | "promptVersion">, promptVersion: number): boolean {
  // (Round 9 follow-up 3: the server's COMPOSED text waits for the model's like a gate template, when the model is on.)
  return (t.textStatus === "TEMPLATE" || t.textStatus === "COMPOSED") && t.promptVersion !== null && Number(t.promptVersion) >= promptVersion;
}

/** The target's budget use as numbers (the driver may hand the JSON column back as text). */
export function textBudgetOf(t: Pick<ReviewTextTarget, "textBudget">): ReviewTextUsage {
  const raw = typeof t.textBudget === "string" ? (JSON.parse(t.textBudget) as Partial<ReviewTextUsage>) : (t.textBudget ?? {});
  return { dayTexts: Number(raw.dayTexts ?? 0), monthTexts: Number(raw.monthTexts ?? 0), monthCostMicroUsd: Number(raw.monthCostMicroUsd ?? 0) };
}

/** Rules 3–5 of the header (pure): why the text is due, or false. */
export function reviewTextDue(
  t: ReviewTextTarget,
  opts: { now: Date; breakerTripped: boolean; promptVersion?: number; limits?: ReviewTextLimits; serverOnly?: boolean },
): ReviewTextDue {
  const promptVersion = opts.promptVersion ?? REVIEW_TEXT_PROMPT_VERSION;
  if (t.analysisStatus !== "DONE" || !t.hasContent) return false;
  const terminal = t.jobStatus != null && TERMINAL_JOB.has(t.jobStatus);
  // Round 9 item K: with the model text off, only an outdated text is due, and it is the server's to write.
  if (opts.serverOnly) return (t.promptVersion === null || Number(t.promptVersion) < promptVersion) && !terminal ? "server" : false;
  // Round 8 (run 6: an imported game kept the old template, nothing queued): over the model budget the text of an older
  // version is still rewritten, by the server alone (llm:false: no model call, no budget).
  if (opts.limits && reviewTextBudgetReached(textBudgetOf(t), opts.limits)) {
    return (t.promptVersion === null || Number(t.promptVersion) < promptVersion) && !terminal ? "server" : false;
  }
  if (t.promptVersion === null || Number(t.promptVersion) < promptVersion) return terminal ? false : "version";
  if (t.textStatus === "PENDING") return terminal ? false : "pending";
  if (isGateTemplate(t, promptVersion)) {
    if (terminal && t.jobStatus !== "DONE") return false;
    if (opts.breakerTripped) return false;
    const at = t.textUpdatedAt ? new Date(t.textUpdatedAt).getTime() : 0;
    return opts.now.getTime() - at >= REVIEW_TEXT_TEMPLATE_RETRY_MS ? "template_retry" : false;
  }
  return false;
}

/** Rules 3–5 of the header (pure), as a boolean. */
export function needsReviewText(t: ReviewTextTarget, opts: { now: Date; breakerTripped: boolean; promptVersion?: number; limits?: ReviewTextLimits }): boolean {
  return reviewTextDue(t, opts) !== false;
}

export function reviewTextJobSql(
  t: Pick<ReviewTextTarget, "gameId" | "color" | "userId">,
  opts: { priority: JobPriority; llm: boolean; reviveDone?: boolean },
): Prisma.Sql {
  return enqueueJobSql({
    kind: "REVIEW_TEXT",
    priority: opts.priority,
    dedupeKey: reviewTextDedupeKey(t.gameId, t.color, REVIEW_TEXT_PROMPT_VERSION),
    userId: t.userId,
    gameId: t.gameId,
    payload: { v: 1, gameId: t.gameId.toString(), color: t.color, promptVersion: REVIEW_TEXT_PROMPT_VERSION, llm: opts.llm },
    onConflict: "raise",
    ...(opts.reviveDone ? { reviveDone: true } : {}),
  });
}

export type ReviewTextEnqueue =
  | { outcome: "queued"; job: Pick<EnqueuedJob, "id" | "status" | "priority" | "created"> }
  | { outcome: "unchanged" | "not_needed" | "not_found" };

type JobRow = { id: bigint | number | string; status: string; priority: number | string; created: boolean };

type EnqueueOpts = {
  priority?: JobPriority;
  llm?: boolean;
  kick?: (body: Parameters<typeof kickWorker>[0]) => Promise<unknown>;
  now?: Date;
  /** Is the coach's daily spend breaker tripped (the web's 60 s cached read)? A gate TEMPLATE waits while it is. */
  breakerTripped?: () => Promise<boolean>;
  /** FIX-3: the review-text budget (default: the env's, effectiveReviewTextLimits). */
  limits?: ReviewTextLimits;
};

export type ReviewTextDecision = { target: ReviewTextTarget | null; due: ReviewTextDue };

/** Reads this viewer's side and decides whether its text is due (rules 3–4). One statement, plus the cached breaker. */
export async function reviewTextDecision(
  db: GamesDb,
  input: { viewerId: bigint; ref: string },
  opts: Pick<EnqueueOpts, "now" | "breakerTripped" | "limits"> & { serverOnly?: boolean } = {},
): Promise<ReviewTextDecision> {
  const rows = await db.$queryRaw<ReviewTextTarget[]>(reviewTextTargetSql(input.viewerId, input.ref));
  const target = rows[0] ?? null;
  if (!target) return { target: null, due: false };
  const gate = isGateTemplate(target, REVIEW_TEXT_PROMPT_VERSION);
  const breakerTripped = gate && opts.breakerTripped ? await opts.breakerTripped().catch(() => true) : false;
  return { target, due: reviewTextDue(target, { now: opts.now ?? new Date(), breakerTripped, limits: opts.limits ?? effectiveReviewTextLimits(), serverOnly: opts.serverOnly === true }) };
}

/** Enqueues a decided target (the page's after()), then kicks the I/O lane. */
export async function enqueueReviewTextFor(db: GamesDb, decision: ReviewTextDecision, opts: EnqueueOpts = {}): Promise<ReviewTextEnqueue> {
  const target = decision.target;
  if (!target) return { outcome: "not_found" };
  if (!decision.due) return { outcome: "not_needed" };
  const jobs = await db.$queryRaw<JobRow[]>(
    reviewTextJobSql(target, {
      priority: opts.priority ?? JOB_PRIORITY.USER_OPENED,
      // Round 10 (item 12, run 9: an outdated review was rewritten about 5 minutes after it was opened, by the model): an
      // outdated text is rewritten by the server alone first (no model call: seconds); the model's text follows as for
      // any composed text (a later open after REVIEW_TEXT_TEMPLATE_RETRY_MS revives the job with the model).
      llm: decision.due === "server" || decision.due === "version" ? false : (opts.llm ?? true),
      reviveDone: decision.due === "template_retry",
    }),
  );
  const job = jobs[0];
  if (!job) return { outcome: "unchanged" };
  await (opts.kick ?? kickWorker)({ v: 1, reason: "review_text", kinds: ["REVIEW_TEXT"] });
  return {
    outcome: "queued",
    job: { id: BigInt(job.id), status: job.status as EnqueuedJob["status"], priority: Number(job.priority), created: job.created === true },
  };
}

/**
 * Enqueues this viewer's REVIEW_TEXT when the text is due (rules 3–4), then kicks the I/O lane. Callers check rules
 * 1–2. Never throws for a missing game (`not_found`).
 */
export async function enqueueReviewText(db: GamesDb, input: { viewerId: bigint; ref: string }, opts: EnqueueOpts = {}): Promise<ReviewTextEnqueue> {
  return enqueueReviewTextFor(db, await reviewTextDecision(db, input, opts), opts);
}
