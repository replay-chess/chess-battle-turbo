/**
 * Cron task `opsFreshness` (phase-13 plan §7.5, §10.2; interface check N6, R1): once a day, after Postgres is already
 * awake for the cron, four reads in ONE `$transaction([...])` round trip tell whether the operational machinery is alive:
 *
 *   (1) the newest two `backup.completed` audit rows (`audit_logs_category_at_idx (category, at DESC)`, M4): age, plain
 *       size and the storage total the worker summed (`meta.plainBytes`, `meta.backupsTotalBytes`, jobs/backup.ts);
 *   (2) the database size;
 *   (3) the oldest due job a member waits for (priority ≥ JOB_PRIORITY.GAME_ENDED; `jobs_ready_idx`, P3);
 *   (4) whether the future BACKUP and HOUSEKEEPING rows exist (a dead scheduler shows up as a missing next row).
 *
 * It calls no OCI endpoint (H13-2). Each alert is a Sentry message `ops.<alert>` with that fingerprint, so the "Ops
 * freshness" rule pages once per alert (scripts/ops/sentry-alerts.ts):
 *
 *   backup_stale (error)          newest backup older than 26 h, or none
 *   backup_shrunk (error)         newest plain size under 70 % of the previous one
 *   backup_storage_high (warning) backupsTotalBytes over 4 GB (R2's free 10 GB is shared with media)
 *   db_size_warn / db_size_high   over 500 MB (warning) / over 700 MB (error)
 *   queue_stale (error)           a job at priority ≥ GAME_ENDED due for more than 10 min
 *   scheduler_gap (error)         no future BACKUP row or no future HOUSEKEEPING row
 *
 * Switch (R1): `OPS_FRESHNESS=on` (production only). Off → no database read, `{ count: 0, detail: { skipped: 1 } }`, so
 * dev (where BACKUP is off and every run would alert) behaves exactly as before. The report's `data` is the
 * `OpsFreshness` object (schema below; the daily cron's contract test parses it). Times are the database's UTC clock
 * for the queue and the scheduler, the cron's clock for the backup age.
 */
import { z } from "zod";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import type { CronTask, CronTaskResult } from "./index";

type Env = Readonly<Record<string, string | undefined>>;

const HOUR_MS = 3_600_000;
/** A backup older than this is stale (one daily run plus a 2-h margin, plan §7.5). */
export const BACKUP_MAX_AGE_MS = 26 * HOUR_MS;
/** Under this share of the previous plain size the newest backup is suspect (the worker's shrink guard, §8.6). */
export const BACKUP_SHRINK_RATIO = 0.7;
/** R2 free storage is 10 GB in total, shared with media (feasibility §2.5). */
export const BACKUP_STORAGE_WARN_BYTES = 4_000_000_000;
/** DM §10.3: the Free-plan size marks (they matter only if production were on Free). */
export const DB_SIZE_WARN_MB = 500;
export const DB_SIZE_HIGH_MB = 700;
/** A job a member waits for, due longer than this, is stale. */
export const QUEUE_STALE_SEC = 600;

export const OPS_ALERTS = [
  "backup_stale",
  "backup_shrunk",
  "backup_storage_high",
  "db_size_warn",
  "db_size_high",
  "queue_stale",
  "scheduler_gap",
] as const;
export type OpsAlertName = (typeof OPS_ALERTS)[number];
export type OpsAlertLevel = "error" | "warning";

/** The `opsFreshness` entry of the daily cron's report (`tasks.opsFreshness.data`). */
export const OpsFreshness = z.strictObject({
  checkedAt: z.iso.datetime(),
  backup: z.strictObject({
    newestAt: z.iso.datetime().nullable(),
    ageHours: z.number().nonnegative().nullable(),
    plainBytes: z.number().int().nonnegative().nullable(),
    previousPlainBytes: z.number().int().nonnegative().nullable(),
    totalBytes: z.number().int().nonnegative().nullable(),
  }),
  dbMb: z.number().nonnegative(),
  queueOldestSec: z.number().nonnegative().nullable(),
  scheduler: z.strictObject({ backupNext: z.number().int().nonnegative(), housekeepingNext: z.number().int().nonnegative() }),
  alerts: z.array(z.strictObject({ alert: z.enum(OPS_ALERTS), level: z.enum(["error", "warning"]) })),
});
export type OpsFreshness = z.infer<typeof OpsFreshness>;

// The four statements (plan §7.5); `(now() AT TIME ZONE 'UTC')` because `jobs` and `audit_logs` store UTC timestamps
// without a zone (the repo's convention), so the comparison never depends on the session's TimeZone.
export const OPS_BACKUPS_SQL = `SELECT at, (meta->>'plainBytes')::bigint AS bytes, (meta->>'backupsTotalBytes')::bigint AS total
FROM audit_logs WHERE category = 'SYSTEM' AND action = 'backup.completed'
ORDER BY at DESC LIMIT 2`;
export const OPS_DB_SIZE_SQL = `SELECT (pg_database_size(current_database()) / 1048576.0)::float8 AS mb`;
export const OPS_QUEUE_SQL = `SELECT extract(epoch FROM (now() AT TIME ZONE 'UTC') - min("runAt"))::float8 AS sec
FROM jobs WHERE status = 'QUEUED' AND priority >= $1 AND "runAt" <= (now() AT TIME ZONE 'UTC')`;
export const OPS_SCHEDULER_SQL = `SELECT (count(*) FILTER (WHERE kind = 'BACKUP'))::int AS backup_next, (count(*) FILTER (WHERE kind = 'HOUSEKEEPING'))::int AS hk_next
FROM jobs WHERE status = 'QUEUED' AND kind IN ('BACKUP', 'HOUSEKEEPING') AND "runAt" > (now() AT TIME ZONE 'UTC')`;

type Num = number | bigint | string | null;
export type OpsRows = {
  backups: { at: Date; bytes: Num; total: Num }[];
  db: { mb: Num }[];
  queue: { sec: Num }[];
  scheduler: { backup_next: Num; hk_next: Num }[];
};

export interface OpsFreshnessDeps {
  env: () => Env;
  /** The four statements in one `$transaction([...])`. */
  read: () => Promise<OpsRows>;
  alert: (name: OpsAlertName, level: OpsAlertLevel, extra: Record<string, unknown>) => void | Promise<void>;
}

/** What the read needs of a Prisma client (the production one, or a test's spy). */
export interface OpsClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): PromiseLike<T> & Promise<T>;
  $transaction<P extends readonly PromiseLike<unknown>[]>(queries: [...P]): Promise<{ [K in keyof P]: Awaited<P[K]> }>;
}

/** The production read: one `$transaction([...])` (Prisma sends the four statements in one transaction). */
export async function readOpsRows(client?: OpsClient): Promise<OpsRows> {
  const prisma: OpsClient = client ?? ((await import("@/lib/prisma")).prisma as unknown as OpsClient);
  const [backups, db, queue, scheduler] = await prisma.$transaction([
    prisma.$queryRawUnsafe<OpsRows["backups"]>(OPS_BACKUPS_SQL),
    prisma.$queryRawUnsafe<OpsRows["db"]>(OPS_DB_SIZE_SQL),
    prisma.$queryRawUnsafe<OpsRows["queue"]>(OPS_QUEUE_SQL, JOB_PRIORITY.GAME_ENDED),
    prisma.$queryRawUnsafe<OpsRows["scheduler"]>(OPS_SCHEDULER_SQL),
  ]);
  return { backups, db, queue, scheduler };
}

const defaultDeps: OpsFreshnessDeps = {
  env: () => process.env,
  read: () => readOpsRows(),
  alert: async (name, level, extra) => {
    // `ops.<alert>` with that fingerprint (scripts/ops/sentry-alerts.ts "Ops freshness" pages once per alert). Outside
    // Next's bundler (plain Node) the module may arrive as a namespace with a default export.
    const mod = (await import("@sentry/nextjs")) as typeof import("@sentry/nextjs") & { default?: typeof import("@sentry/nextjs") };
    const Sentry = typeof mod.captureMessage === "function" ? mod : mod.default;
    Sentry?.captureMessage(`ops.${name}`, { level, fingerprint: [`ops.${name}`], tags: { cron_task: "opsFreshness" }, extra });
    const { logger } = await import("@/lib/logger");
    // a log line too (warn: logger.error would add a second Sentry event for the same alert)
    logger.warn(`[cron] ops.${name}`, { task: "opsFreshness", alert: name, level });
  },
};

const num = (v: Num | undefined): number | null => (v === null || v === undefined ? null : Number(v));

/** The freshness object and its alerts from the four reads (pure; `nowMs` is the cron's clock). */
export function evaluateOps(rows: OpsRows, nowMs: number): OpsFreshness {
  const [newest, previous] = rows.backups;
  const newestMs = newest ? new Date(newest.at).getTime() : null;
  const plainBytes = num(newest?.bytes);
  const previousPlainBytes = num(previous?.bytes);
  const totalBytes = num(newest?.total);
  const dbMb = num(rows.db[0]?.mb) ?? 0;
  const queueSec = num(rows.queue[0]?.sec);
  const backupNext = num(rows.scheduler[0]?.backup_next) ?? 0;
  const housekeepingNext = num(rows.scheduler[0]?.hk_next) ?? 0;
  const ageMs = newestMs === null ? null : Math.max(0, nowMs - newestMs);

  const alerts: OpsFreshness["alerts"] = [];
  const raise = (alert: OpsAlertName, level: OpsAlertLevel) => alerts.push({ alert, level });
  if (ageMs === null || ageMs > BACKUP_MAX_AGE_MS) raise("backup_stale", "error");
  if (plainBytes !== null && previousPlainBytes !== null && previousPlainBytes > 0 && plainBytes < previousPlainBytes * BACKUP_SHRINK_RATIO) {
    raise("backup_shrunk", "error");
  }
  if (totalBytes !== null && totalBytes > BACKUP_STORAGE_WARN_BYTES) raise("backup_storage_high", "warning");
  if (dbMb > DB_SIZE_HIGH_MB) raise("db_size_high", "error");
  else if (dbMb > DB_SIZE_WARN_MB) raise("db_size_warn", "warning");
  if (queueSec !== null && queueSec > QUEUE_STALE_SEC) raise("queue_stale", "error");
  if (backupNext === 0 || housekeepingNext === 0) raise("scheduler_gap", "error");

  return {
    checkedAt: new Date(nowMs).toISOString(),
    backup: {
      newestAt: newestMs === null ? null : new Date(newestMs).toISOString(),
      ageHours: ageMs === null ? null : Math.round((ageMs / HOUR_MS) * 100) / 100,
      plainBytes,
      previousPlainBytes,
      totalBytes,
    },
    dbMb: Math.round(dbMb * 10) / 10,
    queueOldestSec: queueSec === null ? null : Math.max(0, Math.round(queueSec)),
    scheduler: { backupNext, housekeepingNext },
    alerts,
  };
}

/** Whether the switch is on (`OPS_FRESHNESS=on`, R1). */
export function opsFreshnessOn(env: Env): boolean {
  return env.OPS_FRESHNESS?.trim().toLowerCase() === "on";
}

export function createOpsFreshness(overrides: Partial<OpsFreshnessDeps> = {}): CronTask {
  const deps: OpsFreshnessDeps = { ...defaultDeps, ...overrides };
  return {
    name: "opsFreshness",
    async run(ctx): Promise<CronTaskResult> {
      if (!opsFreshnessOn(deps.env())) return { count: 0, detail: { skipped: 1 } };
      const data = evaluateOps(await deps.read(), ctx.clock());
      for (const a of data.alerts) {
        await deps.alert(a.alert, a.level, {
          backupAgeHours: data.backup.ageHours,
          plainBytes: data.backup.plainBytes,
          previousPlainBytes: data.backup.previousPlainBytes,
          totalBytes: data.backup.totalBytes,
          dbMb: data.dbMb,
          queueOldestSec: data.queueOldestSec,
          scheduler: data.scheduler,
        });
      }
      const detail: Record<string, number> = {
        alerts: data.alerts.length,
        dbMb: data.dbMb,
        backupNext: data.scheduler.backupNext,
        housekeepingNext: data.scheduler.housekeepingNext,
      };
      if (data.backup.ageHours !== null) detail.backupAgeHours = data.backup.ageHours;
      if (data.queueOldestSec !== null) detail.queueOldestSec = data.queueOldestSec;
      return { count: data.alerts.length, detail, data };
    },
  };
}

export const opsFreshness = createOpsFreshness();
