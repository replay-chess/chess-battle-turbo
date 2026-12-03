// The analysis completion hook (phase-10 plan §3.3, §7.8, §8.11 REVIEW_READY): `afterAnalysis` returns the statements
// that ride in pipeline/analyze-game.ts's final batch for a freshly analysed game (never for a regrade), so they commit
// with the analysis or not at all, and cost no round trip:
//
//   1. MILESTONES_EVALUATE for each member enrolled in P10 (debounced 60 s, one row per member `ms:<userId>`; same
//      conflict rule as the web's `milestonesJobSql`): FIRST_REVIEW / REVIEWS_100 move with every analysed game;
//   2. REVIEW_READY for a member who played the game (live or bot game), with the review_ready channel on (push with
//      an enabled device, or email): `review_ready:<userRef>:<gameRef>`, `data.longWait` when the analysis took longer
//      than 2 minutes, plus its NOTIFY_DISPATCH drain row (due now) when one was written.
//
// "Enrolled" is the worker's view of the per-user `account-v3` flag, which it cannot evaluate: the member has P10
// state that only flag-gated web paths (or the stage-B rollout backfills B12/B14) write: a milestone row, a push
// device, or a derived notification column. With the flag off nobody has any, so nothing is enqueued or inserted.
//
// §8.11's rule is an OR: "only when the analysis took > 2 min OR the user had no live socket at completion" (verify-2
// M5: it was an AND). The wait is known here (`longWait`); the socket is asked by the drain that runs right after the
// completion (due now): it asks the socket's `/internal/presence` (FIX-1) and skips a row ("online") only for a member
// who is on the site AND whose analysis was quick, where the review lands live. A long wait always sends.
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY, MilestonesEvaluatePayloadV1, type AnalyzeReason, type MilestoneTrigger } from "@repo/contracts/internal/jobs";
import { notifyDrainDedupeKey } from "@repo/contracts/internal/jobs";
import { stmt, type Statement } from "../../db/client";
import { NOW } from "../../queue/claim";
import { newNotificationRef } from "../../notify/rows";

export interface AfterAnalysisInput {
  /** The members of the analysed game (user ids as decimal strings, as job payloads carry them). */
  members: readonly { userId: string; userRef: string }[];
  gameId: string;
  gameRef: string;
  /** Why the analysis ran (REVIEW_READY only for a game just played: live_end, bot_end). */
  reason: AnalyzeReason;
  /** How long the member waited: from the job's creation to now. */
  waitedMs: number;
  nowMs: number;
}

/** MILESTONES_EVALUATE debounce (the web's MILESTONES_DEBOUNCE_MS). */
export const AFTER_ANALYSIS_DEBOUNCE_MS = 60_000;
/** A REVIEW_READY whose analysis took longer than this goes out even to a member on the site (`data.longWait`). */
export const REVIEW_READY_AFTER_MS = 2 * 60_000;
const REVIEW_READY_REASONS: ReadonlySet<AnalyzeReason> = new Set(["live_end", "bot_end"]);

/** True when boot wired the P10 account group (`deps.account`); harnesses without it keep today's final batch. */
export function accountHookEnabled(deps: object): boolean {
  return "account" in deps && (deps as { account?: unknown }).account !== undefined;
}

/** SQL: the member (`m.uid`) is enrolled in P10 (see the header). */
export const ENROLLED_SQL = `(EXISTS (SELECT 1 FROM user_milestones um WHERE um."userId" = m.uid)
  OR EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps."userId" = m.uid)
  OR EXISTS (SELECT 1 FROM user_settings us WHERE us."userId" = m.uid
              AND (us."reminderUtcMinute" IS NOT NULL OR cardinality(us."pushOptIns") > 0 OR cardinality(us."emailOptIns") > 0)))`;

/**
 * The debounced conflict rule of the one MILESTONES_EVALUATE row per member (`ms:<userId>`), the same as the web's
 * `milestonesJobSql`: QUEUED → later runAt (silent only if both triggers are), RUNNING → `rerun`, finished → re-armed.
 */
const LIVE = `jobs.status IN ('QUEUED', 'RUNNING')`;
export const MILESTONES_CONFLICT_SQL = `ON CONFLICT ("dedupeKey") DO UPDATE SET
  "runAt"   = CASE WHEN jobs.status = 'QUEUED' THEN GREATEST(jobs."runAt", EXCLUDED."runAt")
                   WHEN jobs.status = 'RUNNING' THEN jobs."runAt" ELSE EXCLUDED."runAt" END,
  payload   = CASE WHEN jobs.status = 'QUEUED' THEN jobs.payload || jsonb_build_object('trigger', EXCLUDED.payload -> 'trigger',
                     'silent', COALESCE((jobs.payload ->> 'silent')::boolean, false) AND COALESCE((EXCLUDED.payload ->> 'silent')::boolean, false))
                   WHEN jobs.status = 'RUNNING' THEN jobs.payload || '{"rerun": true}'::jsonb
                   ELSE EXCLUDED.payload END,
  status    = CASE WHEN ${LIVE} THEN jobs.status ELSE 'QUEUED'::"JobStatus" END,
  attempts  = CASE WHEN ${LIVE} THEN jobs.attempts ELSE 0 END,
  priority  = EXCLUDED.priority,
  "maxAttempts" = EXCLUDED."maxAttempts",
  "lockedBy"    = CASE WHEN ${LIVE} THEN jobs."lockedBy" END,
  "lockedAt"    = CASE WHEN ${LIVE} THEN jobs."lockedAt" END,
  "heartbeatAt" = CASE WHEN ${LIVE} THEN jobs."heartbeatAt" END,
  "lastError"   = CASE WHEN ${LIVE} THEN jobs."lastError" END,
  result        = CASE WHEN ${LIVE} THEN jobs.result END,
  "startedAt"   = CASE WHEN ${LIVE} THEN jobs."startedAt" END,
  "finishedAt"  = CASE WHEN ${LIVE} THEN jobs."finishedAt" END`;

/** The members' debounced MILESTONES_EVALUATE rows (enrolled members only), one statement. */
export function milestonesAfterAnalysisStatement(userIds: readonly string[], nowMs: number): Statement {
  return milestonesTriggerStatement(userIds, nowMs, "analysis");
}

/**
 * The same debounced rows for another producer (§7.8 triggers): `import` rides in IMPORT_SYNC's finish batch when the
 * run added games (FIX-1, verify-1 m15).
 */
export function milestonesTriggerStatement(userIds: readonly string[], nowMs: number, trigger: MilestoneTrigger): Statement {
  const payloads = userIds.map((u) => JSON.stringify(MilestonesEvaluatePayloadV1.parse({ v: 1, userId: u, trigger })));
  return stmt(
    `INSERT INTO jobs (kind, priority, "fairSeq", "dedupeKey", "userId", payload, "runAt", "maxAttempts")
SELECT 'MILESTONES_EVALUATE'::"JobKind", $3::smallint, 0, 'ms:' || m.uid::text, m.uid, m.payload,
       ($4::timestamptz AT TIME ZONE 'UTC'), $5::smallint
  FROM unnest($1::bigint[], $2::jsonb[]) AS m(uid, payload)
 WHERE ${ENROLLED_SQL}
${MILESTONES_CONFLICT_SQL}
RETURNING id::text AS id`,
    [[...userIds], payloads, JOB_PRIORITY.MILESTONES, new Date(nowMs + AFTER_ANALYSIS_DEBOUNCE_MS).toISOString(), JOB_MAX_ATTEMPTS.MILESTONES_EVALUATE],
  );
}

/** REVIEW_READY rows for the members whose review_ready channel is on (one statement), keyed per member and game. */
export function reviewReadyKey(userRef: string, gameRef: string): string {
  return `review_ready:${userRef}:${gameRef}`;
}

export function reviewReadyStatement(input: AfterAnalysisInput): Statement {
  return stmt(
    `INSERT INTO notifications ("referenceId", "userId", kind, "dedupeKey", title, body, url, data, "runAt", "pushStatus", "emailStatus", "createdAt")
SELECT m.ref, gp."userId", 'REVIEW_READY'::"NotificationKind", 'review_ready:' || u."referenceId" || ':' || $3,
       'Your review is ready',
       left('Your game against ' || COALESCE(NULLIF(gp."opponentName", ''), 'your opponent') || ' has been reviewed.', 300),
       '/review/' || $3, jsonb_build_object('gameRef', $3::text, 'longWait', $5::boolean), ${NOW},
       CASE WHEN p.push THEN 'PENDING' ELSE 'SKIPPED' END::"DeliveryStatus",
       CASE WHEN p.email THEN 'PENDING' ELSE 'SKIPPED' END::"DeliveryStatus", ${NOW}
  FROM unnest($1::bigint[], $2::text[]) AS m(uid, ref)
  JOIN game_players gp ON gp."gameId" = $4::bigint AND gp."userId" = m.uid
  JOIN users u ON u.id = m.uid AND u."isActive"
  JOIN user_settings s ON s."userId" = m.uid
  CROSS JOIN LATERAL (SELECT
      'REVIEW_READY' = ANY(s."pushOptIns") AND EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps."userId" = m.uid AND ps."disabledAt" IS NULL) AS push,
      'REVIEW_READY' = ANY(s."emailOptIns") AS email) p
 WHERE p.push OR p.email
ON CONFLICT ("dedupeKey") DO NOTHING
RETURNING id::text AS id`,
    [input.members.map((m) => m.userId), input.members.map(() => newNotificationRef(input.nowMs)), input.gameRef, input.gameId, input.waitedMs > REVIEW_READY_AFTER_MS],
  );
}

/** The drain at once, inserted only when a REVIEW_READY row of this game is pending (written just before it). */
export function reviewReadyDrainStatement(input: AfterAnalysisInput): Statement {
  const runAt = new Date(input.nowMs);
  const keys = input.members.map((m) => reviewReadyKey(m.userRef, input.gameRef));
  // The same row as notify/rows.ts dispatchJobStatement (`raise`, a DONE drain of that minute revived), guarded.
  return stmt(
    `INSERT INTO jobs (kind, priority, "fairSeq", "dedupeKey", payload, "runAt", "maxAttempts")
SELECT 'NOTIFY_DISPATCH'::"JobKind", $1::smallint, 0, $2::varchar(120), $3::jsonb, ($4::timestamptz AT TIME ZONE 'UTC'), $5::smallint
 WHERE EXISTS (SELECT 1 FROM notifications WHERE "dedupeKey" = ANY($6::text[]) AND ("pushStatus" = 'PENDING' OR "emailStatus" = 'PENDING'))
ON CONFLICT ("dedupeKey") DO UPDATE SET
  "runAt" = CASE WHEN jobs.status = 'QUEUED' AND jobs.attempts = 0 THEN LEAST(jobs."runAt", EXCLUDED."runAt")
                 WHEN jobs.status IN ('DONE', 'FAILED', 'CANCELLED') THEN EXCLUDED."runAt" ELSE jobs."runAt" END,
  status = CASE WHEN jobs.status IN ('DONE', 'FAILED', 'CANCELLED') THEN 'QUEUED'::"JobStatus" ELSE jobs.status END,
  attempts = CASE WHEN jobs.status IN ('DONE', 'FAILED', 'CANCELLED') THEN 0 ELSE jobs.attempts END,
  "lockedBy" = CASE WHEN jobs.status IN ('DONE', 'FAILED', 'CANCELLED') THEN NULL ELSE jobs."lockedBy" END,
  "finishedAt" = CASE WHEN jobs.status IN ('DONE', 'FAILED', 'CANCELLED') THEN NULL ELSE jobs."finishedAt" END,
  result = CASE WHEN jobs.status IN ('DONE', 'FAILED', 'CANCELLED') THEN NULL ELSE jobs.result END
RETURNING id::text AS id`,
    [
      JOB_PRIORITY.NOTIFY,
      notifyDrainDedupeKey(runAt),
      JSON.stringify({ v: 1, minute: runAt.toISOString().slice(0, 16) }),
      runAt.toISOString(),
      JOB_MAX_ATTEMPTS.NOTIFY_DISPATCH,
      keys,
    ],
  );
}

/** The statements for the analysis's final batch (none when the game has no member). */
export function afterAnalysis(input: AfterAnalysisInput): Statement[] {
  if (input.members.length === 0) return [];
  const out: Statement[] = [milestonesAfterAnalysisStatement(input.members.map((m) => m.userId), input.nowMs)];
  if (REVIEW_READY_REASONS.has(input.reason)) {
    out.push(reviewReadyStatement(input), reviewReadyDrainStatement(input));
  }
  return out;
}
