// BACKUP (phase-13 plan §7.6, §8.6, D9): the nightly copy of the whole database, on the I/O lane at
// JOB_PRIORITY.HOUSEKEEPING, 21:00 UTC (the HOUSEKEEPING minute: one Neon wake a day).
//
//   kill switch     a scheduled row (`backup:<day>`) with BACKUP_ENABLED off ends DONE `skipped: "disabled"`; a
//                   manual row (`backup:manual:<ts>`, payload `manual: true`) runs either way, under BACKUP_PREFIX
//                   (neon/dev outside production), and never plans a next row
//   the copy        backup/pgdump.ts runBackup(): dump → TOC check → age → R2 (tmp → daily with metadata), Sunday weekly
//                   copy, retention with the shrink guard, `backupsTotalBytes`
//   final batch     lock guard · audit_logs `backup.completed` (SYSTEM, WORKER, meta below) · the next day's row
//                   (`ON CONFLICT ("dedupeKey") DO NOTHING`, only with BACKUP_ENABLED) · DONE: one transaction
//   failure         the handler writes its own failure in one batch: lock guard · the job QUEUED again in
//                   BACKUP_RETRY_SEC (15 min) or FAILED after JOB_MAX_ATTEMPTS.BACKUP (4: the first try and 3 retries)
//                   · audit `backup.failed` (every failed attempt: the admin feed's "retry 2 of 3") · the next day's
//                   row, so one bad night never stops the schedule; then Sentry captureException
//   Sentry          cron monitor `worker-backup` (scheduled rows only): `in_progress` at the start, `ok` or `error`
//
// `backup.completed` meta (§7.6; opsFreshness reads plainBytes and backupsTotalBytes): key, plainBytes, cipherBytes,
// sha256, tocEntries, tables, schemaHead, pgDumpVersion, durationMs, backupsTotalBytes, deleted, suspectShrink,
// weeklyKey, manual, reused. Never a URL, a credential or a recipient.
import { auditSql } from "@repo/db/audit";
import { BACKUP_RETRY_SEC } from "@repo/contracts/internal/jobs";
import { backupConfigured, type BackupSettings } from "../config/env";
import { fromPrisma, wasRetried, type Statement } from "../db/client";
import { BackupStageError, runBackup, type BackupRunInput, type BackupRunResult } from "../backup/pgdump";
import { followingRowStatement } from "../backup/schedule";
import { doneByMeStatement, doneStatement, failStatement, isLockLost, lockGuardStatement } from "../queue/outcome";
import { JobAborted, type JobContext, type JobHandler } from "./types";

/** The Sentry cron monitor of the nightly backup (plan §10.2, D11). */
export const BACKUP_MONITOR = "worker-backup";

/**
 * fix-r27 (audit item 9): two Sentry gauges next to the cron monitor.
 *
 *   worker.backup.bytes                the dump's size (plainBytes) of the copy that just finished
 *   worker.backup.last_success_age_s   seconds since the last finished copy: 0 when one finishes, the growing age at
 *                                      the start of every BACKUP run and after every failed attempt
 *
 * The time of the last copy is kept in memory; after a restart it is read once from audit_logs (`backup.completed`),
 * in a BACKUP run, when the database is awake anyway. No timer and no idle query (the worker keeps neither). A night
 * with no BACKUP row at all sends nothing: the cron monitor's missed check-in covers that.
 */
export const LAST_BACKUP_STATEMENT: Statement = {
  // The (category, at DESC) index answers it: the newest SYSTEM rows first, one row read.
  text: `SELECT (extract(epoch FROM at) * 1000)::float8 AS "ms" FROM audit_logs WHERE category = 'SYSTEM' AND action = 'backup.completed' ORDER BY at DESC LIMIT 1`,
  values: [],
};

/** Sends `worker.backup.last_success_age_s` when the last copy's time is known. Never throws. */
export async function gaugeBackupAge(ctx: Pick<Ctx, "metrics" | "telemetry" | "clock" | "db" | "log">): Promise<void> {
  try {
    if (ctx.metrics.lastBackupOkAtMs === null) {
      const rows = await ctx.db.query<{ ms: number | string | null }>(LAST_BACKUP_STATEMENT);
      const ms = rows[0]?.ms === null || rows[0]?.ms === undefined ? NaN : Number(rows[0].ms);
      if (Number.isFinite(ms)) ctx.metrics.lastBackupOkAtMs = ms;
    }
    const at = ctx.metrics.lastBackupOkAtMs;
    if (at === null) return;
    ctx.telemetry.metric("gauge", "worker.backup.last_success_age_s", Math.max(0, Math.round((ctx.clock.now() - at) / 1000)));
  } catch (error) {
    ctx.log.warn("backup age gauge failed", { error });
  }
}

export interface BackupDeps {
  settings: BackupSettings;
  /** Test seams for the pipeline (the int tests: a 5 MB part size, no nice/ionice). */
  pipeline?: Pick<BackupRunInput, "prefixArgv" | "childEnv" | "partBytes" | "timeoutMs">;
  run?: (input: BackupRunInput) => Promise<BackupRunResult>;
}

type Ctx = JobContext<"BACKUP">;

function auditStatement(ctx: Ctx, action: "backup.completed" | "backup.failed", targetId: string, meta: Record<string, string | number | boolean | null>): Statement {
  return fromPrisma(
    auditSql(
      { category: "SYSTEM", action, actorKind: "WORKER", targetType: "backup", targetId, meta },
      { strict: ctx.appEnv !== "production" },
    ),
  );
}

/** One guarded batch; a lost response whose batch committed (DONE by me) counts as written, never twice. */
async function guardedBatch(ctx: Ctx, statements: Statement[]): Promise<void> {
  try {
    await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), ...statements]);
  } catch (error) {
    if (isLockLost(error) && wasRetried(error) && (await ctx.db.query(doneByMeStatement(ctx.job.id, ctx.me))).length > 0) {
      ctx.log.warn("backup final batch committed but its response was lost");
      return;
    }
    throw error;
  }
  ctx.heartbeat.noteWrite();
}

export function backupHandler(deps: BackupDeps): JobHandler<"BACKUP"> {
  const run = deps.run ?? runBackup;
  return {
    kind: "BACKUP",
    async run(ctx) {
      const s = deps.settings;
      const { day } = ctx.payload;
      const manual = ctx.payload.manual === true;
      if (!manual && !s.enabled) {
        await guardedBatch(ctx, [doneStatement(ctx.job.id, ctx.me, { skipped: "disabled", day })]);
        ctx.log.info("backup skipped: BACKUP_ENABLED is off", { day });
        return "done";
      }
      if (!backupConfigured(s)) {
        // boot registers the handler only when configured; a row reaching here is a config change at runtime
        await guardedBatch(ctx, [doneStatement(ctx.job.id, ctx.me, { skipped: "not_configured", day })]);
        return "done";
      }
      if (!manual) await gaugeBackupAge(ctx);
      const next = s.enabled && !manual ? [followingRowStatement(day, new Date(ctx.clock.now()))] : [];
      const checkIn = manual ? undefined : ctx.telemetry.cronCheckIn(BACKUP_MONITOR, "in_progress");
      let result: BackupRunResult;
      try {
        result = await run({
          settings: s,
          jobId: ctx.job.id,
          attempt: ctx.job.attempts,
          day,
          manual,
          now: () => ctx.clock.now(),
          signal: ctx.signal,
          log: ctx.log,
          ...(deps.pipeline ?? {}),
        });
      } catch (error) {
        if (!manual) ctx.telemetry.cronCheckIn(BACKUP_MONITOR, "error", checkIn);
        if (ctx.signal.aborted) throw new JobAborted(String(ctx.signal.reason ?? "stopping"));
        await failAttempt(ctx, error, next, manual);
        if (!manual) await gaugeBackupAge(ctx);
        return "failed";
      }

      const meta = {
        key: result.key,
        plainBytes: result.plainBytes,
        cipherBytes: result.cipherBytes,
        sha256: result.sha256,
        tocEntries: result.tocEntries,
        tables: result.tables,
        schemaHead: result.schemaHead,
        pgDumpVersion: result.pgDumpVersion,
        durationMs: result.durationMs,
        backupsTotalBytes: result.backupsTotalBytes,
        deleted: result.deleted,
        retentionRefused: result.retentionRefused,
        suspectShrink: result.suspectShrink,
        weeklyKey: result.weeklyKey,
        manual,
        reused: result.reused,
      };
      try {
        await guardedBatch(ctx, [
          auditStatement(ctx, "backup.completed", day, meta),
          ...next,
          doneStatement(ctx.job.id, ctx.me, {
            key: result.key,
            plainBytes: result.plainBytes,
            cipherBytes: result.cipherBytes,
            tocEntries: result.tocEntries,
            durationMs: result.durationMs,
            deleted: result.deleted,
            suspectShrink: result.suspectShrink,
          }),
        ]);
      } catch (error) {
        if (!manual) ctx.telemetry.cronCheckIn(BACKUP_MONITOR, "error", checkIn);
        throw error;
      }
      if (result.suspectShrink) {
        // opsFreshness raises `backup_shrunk` from the audit row; the retention deleted nothing.
        ctx.log.error("backup is under 70 % of the previous copy: nothing was deleted", {
          plainBytes: result.plainBytes,
          previousPlainBytes: result.previousPlainBytes,
        });
      }
      if (!manual) ctx.telemetry.cronCheckIn(BACKUP_MONITOR, "ok", checkIn);
      if (!manual) {
        // The scheduled copy only: a manual one goes to another prefix and says nothing about the nightly schedule.
        ctx.metrics.lastBackupOkAtMs = ctx.clock.now();
        try {
          ctx.telemetry.metric("gauge", "worker.backup.bytes", result.plainBytes);
          ctx.telemetry.metric("gauge", "worker.backup.last_success_age_s", 0);
        } catch {
          // Telemetry never fails a backup.
        }
      }
      ctx.log.info("backup done", { key: result.key, plainBytes: result.plainBytes, ms: result.durationMs, deleted: result.deleted, manual });
      return "done";
    },
  };
}

/** The attempt's own failure write (retry in 15 min, or FAILED), its audit row and the next day's row. */
async function failAttempt(ctx: Ctx, error: unknown, next: Statement[], manual: boolean): Promise<void> {
  const stage = error instanceof BackupStageError ? error.stage : "internal";
  const timeout = (error as { name?: unknown } | null)?.name === "TimeoutError";
  const code = timeout ? "timeout" : "internal";
  const message = error instanceof BackupStageError ? error.message : timeout ? "backup took longer than its budget" : "backup failed";
  const attempt = ctx.job.attempts;
  const terminal = attempt >= ctx.job.maxAttempts;
  ctx.metrics.jobFailed(code);
  ctx.telemetry.captureException(error, { kind: "BACKUP", jobId: ctx.job.id, attempt, stage, terminal });
  ctx.log.error("backup attempt failed", { stage, attempt, terminal, error });
  const fail = failStatement({ jobId: ctx.job.id, me: ctx.me, code, message, attempt, kind: "BACKUP", delaySec: BACKUP_RETRY_SEC });
  try {
    await ctx.db.batch([
      lockGuardStatement(ctx.job.id, ctx.me),
      fail,
      auditStatement(ctx, "backup.failed", ctx.payload.day, {
        stage,
        code,
        attempt,
        maxAttempts: ctx.job.maxAttempts,
        retriesLeft: Math.max(ctx.job.maxAttempts - attempt, 0),
        terminal,
        manual,
      }),
      ...next,
    ]);
    ctx.heartbeat.noteWrite();
  } catch (writeError) {
    if (isLockLost(writeError)) throw writeError;
    // The job stays RUNNING under this lock; the reaper requeues it.
    ctx.log.error("backup failure write failed", { error: writeError });
  }
}
