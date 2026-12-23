// The P10 job rows written by the web (phase-10 plan §7.8; build plan WP0-SCHEMA): one upsert builder per account and
// notification kind with its dedupe key, its JOB_PRIORITY name and its conflict rule, plus `kickAt` through the
// existing signed kick client. Every builder returns a Prisma.Sql (one `INSERT … ON CONFLICT … RETURNING` statement)
// so a caller runs it inside its own transaction (the deletion transaction, the export request, a producer's insert);
// `runJobSql` executes one and maps the row. Wave-2/3 producers call these only for members with `account-v3` on.
//
//   kind                   dedupe key                    priority        on conflict
//   NOTIFY_DISPATCH        notify-drain:<runAt minute>   NOTIFY 30       raise, revive DONE (a drain that already ran
//                                                                         for that minute runs again for the new row)
//   NOTIFY_REMINDERS       rem:<UTC date>:<minute>       NOTIFY 30       keep
//   MILESTONES_EVALUATE    ms:<userId>                   MILESTONES 10   debounce: QUEUED → runAt = GREATEST(old, new),
//                                                                         RUNNING → payload.rerun, finished → re-armed
//   EXPORT_BUILD           export:<userId>:<UTC date>    EXPORT_BUILD 70 keep
//   ACCOUNT_PURGE          purge:<accountDeletionId>     ACCOUNT_PURGE 90 requeue (the re-enqueue sweep re-arms it)
//   MEMBERSHIP_PAUSE_EDGE  pause:<userId>:<edge>:<date>  PAUSE_EDGE 60   keep
//   BILLING_CUSTOMER_SYNC     billingcust:<userId>          ACCOUNT_SYNC 20 requeue (the latest name/email wins)
//   R2_SWEEP               cron:R2_SWEEP:<UTC date>      HOUSEKEEPING 0  keep
import {
  JOB_MAX_ATTEMPTS,
  JOB_PRIORITY,
  MilestonesEvaluatePayloadV1,
  accountPurgeDedupeKey,
  accountSyncDedupeKey,
  exportDedupeKey,
  milestonesDedupeKey,
  notifyDrainDedupeKey,
  pauseEdgeDedupeKey,
  r2SweepDedupeKey,
  remindersDedupeKey,
  type JobKind,
  type JobStatus,
  type MilestoneTrigger,
  type PauseEdge,
} from "@repo/contracts/internal/jobs";
import type { KickReason } from "@repo/contracts/internal/kick";
import { Prisma } from "@repo/db";
import { enqueueJobSql } from "@repo/db/jobs";
import { kickWorker, type KickResult } from "@/lib/services/analysis/kick";

/** MILESTONES_EVALUATE waits this long after its latest trigger (§7.8: now + 60 s, debounced). */
export const MILESTONES_DEBOUNCE_MS = 60_000;

/** A UTC calendar day of an instant, `yyyy-mm-dd`. */
export function utcDay(at: Date): string {
  if (Number.isNaN(at.getTime())) throw new Error("utcDay: invalid date");
  return at.toISOString().slice(0, 10);
}

function utcTimestamp(at: Date): Prisma.Sql {
  if (Number.isNaN(at.getTime())) throw new Error("jobs: runAt is an invalid Date");
  return Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

// ── builders ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** One drain of the notifications due at `runAt` (every producer insert and every per-row retry upserts it). */
export function notifyDispatchJobSql(runAt: Date): Prisma.Sql {
  return enqueueJobSql({
    kind: "NOTIFY_DISPATCH",
    priority: JOB_PRIORITY.NOTIFY,
    payload: { v: 1, minute: runAt.toISOString().slice(0, 16) },
    dedupeKey: notifyDrainDedupeKey(runAt),
    runAt,
    onConflict: "raise",
    reviveDone: true,
  });
}

/** The reminders of one UTC minute (`day` = the UTC date of `runAt`); a settings change inside the planned window. */
export function notifyRemindersJobSql(minute: number, runAt: Date): Prisma.Sql {
  const day = utcDay(runAt);
  return enqueueJobSql({
    kind: "NOTIFY_REMINDERS",
    priority: JOB_PRIORITY.NOTIFY,
    payload: { v: 1, day, minute },
    dedupeKey: remindersDedupeKey(day, minute),
    runAt,
    onConflict: "keep",
  });
}

const RETURNING = Prisma.sql`id, status::text AS status, priority, attempts,
  (extract(epoch FROM "runAt") * 1000)::float8 AS "runAtMs", (xmax = 0) AS created`;
const LIVE = Prisma.sql`jobs.status IN ('QUEUED', 'RUNNING')`;

/**
 * The ONE debounced MILESTONES_EVALUATE row per member: a QUEUED row moves to the later runAt (and stays silent only
 * if both triggers are silent), a RUNNING row is flagged `rerun` (the handler re-arms itself), a finished row is
 * re-armed with this payload and a fresh attempt count.
 */
export function milestonesJobSql(userId: bigint, trigger: MilestoneTrigger, opts: { now: Date; silent?: boolean }): Prisma.Sql {
  const payload = MilestonesEvaluatePayloadV1.parse({
    v: 1,
    userId: String(userId),
    trigger,
    ...(opts.silent ? { silent: true } : {}),
  });
  const runAt = new Date(opts.now.getTime() + MILESTONES_DEBOUNCE_MS);
  return Prisma.sql`INSERT INTO jobs (kind, priority, "fairSeq", "dedupeKey", "userId", payload, "runAt", "maxAttempts")
  VALUES ('MILESTONES_EVALUATE'::"JobKind", ${JOB_PRIORITY.MILESTONES}::smallint, 0, ${milestonesDedupeKey(userId)}::varchar(120),
          ${userId}::bigint, ${JSON.stringify(payload)}::jsonb, ${utcTimestamp(runAt)}, ${JOB_MAX_ATTEMPTS.MILESTONES_EVALUATE}::smallint)
  ON CONFLICT ("dedupeKey") DO UPDATE SET
    "runAt"   = CASE WHEN jobs.status = 'QUEUED' THEN GREATEST(jobs."runAt", EXCLUDED."runAt")
                     WHEN jobs.status = 'RUNNING' THEN jobs."runAt" ELSE EXCLUDED."runAt" END,
    payload   = CASE WHEN jobs.status = 'QUEUED' THEN jobs.payload || jsonb_build_object(
                       'trigger', EXCLUDED.payload -> 'trigger',
                       'silent', COALESCE((jobs.payload ->> 'silent')::boolean, false)
                                 AND COALESCE((EXCLUDED.payload ->> 'silent')::boolean, false))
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
    "finishedAt"  = CASE WHEN ${LIVE} THEN jobs."finishedAt" END
  RETURNING ${RETURNING}`;
}

/** The export build of one `data_export_jobs` row (one per member and UTC day; the 24 h limit is that row). */
export function exportBuildJobSql(userId: bigint, exportRef: string, now: Date): Prisma.Sql {
  return enqueueJobSql({
    kind: "EXPORT_BUILD",
    priority: JOB_PRIORITY.EXPORT_BUILD,
    payload: { v: 1, userId: String(userId), exportRef },
    dedupeKey: exportDedupeKey(userId, utcDay(now)),
    userId,
    runAt: now,
    onConflict: "keep",
  });
}

/**
 * The purge of one deletion. `userId` is never set: the user row is deleted in the same transaction. `requeue`, so
 * the cron's re-enqueue sweep re-arms a FAILED or DONE row of a deletion that is still open.
 */
export function accountPurgeJobSql(deletionId: string, runAt: Date): Prisma.Sql {
  return enqueueJobSql({
    kind: "ACCOUNT_PURGE",
    priority: JOB_PRIORITY.ACCOUNT_PURGE,
    payload: { v: 1, deletionId },
    dedupeKey: accountPurgeDedupeKey(deletionId),
    runAt,
    onConflict: "requeue",
  });
}

/** One edge of a pause window: `start` at pausedFrom, `end` at pausedUntil + 6 h (D6); the key carries the edge's UTC date. */
export function pauseEdgeJobSql(userId: bigint, edge: PauseEdge, at: Date): Prisma.Sql {
  return enqueueJobSql({
    kind: "MEMBERSHIP_PAUSE_EDGE",
    priority: JOB_PRIORITY.PAUSE_EDGE,
    payload: { v: 1, userId: String(userId), edge },
    dedupeKey: pauseEdgeDedupeKey(userId, edge, utcDay(at)),
    userId,
    runAt: at,
    onConflict: "keep",
  });
}

/** The payment provider's customer sync of one member (the Clerk `user.updated` failure path). */
export function accountSyncJobSql(userId: bigint, now: Date): Prisma.Sql {
  return enqueueJobSql({
    kind: "BILLING_CUSTOMER_SYNC",
    priority: JOB_PRIORITY.ACCOUNT_SYNC,
    payload: { v: 1, userId: String(userId) },
    dedupeKey: accountSyncDedupeKey(userId),
    userId,
    runAt: now,
    onConflict: "requeue",
  });
}

/** The day's R2 sweep (planned with HOUSEKEEPING; the web writes it only from ops tools). */
export function r2SweepJobSql(runAt: Date): Prisma.Sql {
  const day = utcDay(runAt);
  return enqueueJobSql({
    kind: "R2_SWEEP",
    priority: JOB_PRIORITY.HOUSEKEEPING,
    payload: { v: 1, day },
    dedupeKey: r2SweepDedupeKey(day),
    runAt,
    onConflict: "keep",
  });
}

// ── running and kicking ──────────────────────────────────────────────────────────────────────────────────────────

export interface P10Job {
  id: bigint;
  status: JobStatus;
  priority: number;
  runAt: Date;
  attempts: number;
  /** true: this statement inserted the row. */
  created: boolean;
}

interface Row {
  id: bigint | number | string;
  status: string;
  priority: number | string;
  attempts: number | string;
  runAtMs: number | string;
  created: boolean;
}

export interface RawQueryClient {
  $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T>;
}

/** Runs one builder. `null` = the conflict rule left an existing row alone (`keep`, or `raise` on a terminal row). */
export async function runJobSql(db: RawQueryClient, sql: Prisma.Sql): Promise<P10Job | null> {
  const rows = await db.$queryRaw<Row[]>(sql);
  const r = rows[0];
  if (!r) return null;
  return {
    id: BigInt(r.id),
    status: r.status as JobStatus,
    priority: Number(r.priority),
    runAt: new Date(Math.round(Number(r.runAtMs))),
    attempts: Number(r.attempts),
    created: r.created === true,
  };
}

/** The P10 kick reasons (CT/internal/kick.ts) and the kinds each one names, so only the I/O lane wakes. */
export const P10_KICK_KINDS = {
  notify: ["NOTIFY_DISPATCH", "NOTIFY_REMINDERS"],
  export: ["EXPORT_BUILD"],
  purge: ["ACCOUNT_PURGE"],
  milestones: ["MILESTONES_EVALUATE"],
  pause_edge: ["MEMBERSHIP_PAUSE_EDGE"],
} as const satisfies Partial<Record<KickReason, readonly JobKind[]>>;
export type P10KickReason = keyof typeof P10_KICK_KINDS;

/**
 * Wakes the worker for a job due at `runAt` (the worker keeps min(runAt) and sleeps until then, D9). Never throws:
 * a lost kick is healed by the worker's next drain. Callers run it inside `after()`. `runAt` is always sent, so two
 * kicks of one second never carry the same signature (the worker refuses a replay; P4 INTEGRATE-2).
 */
export function kickAt(runAt: Date, reason: P10KickReason): Promise<KickResult> {
  return kickWorker({ v: 1, reason, kinds: [...P10_KICK_KINDS[reason]], runAt: runAt.toISOString() });
}
