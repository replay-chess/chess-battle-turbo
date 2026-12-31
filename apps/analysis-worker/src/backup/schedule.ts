// When BACKUP runs (phase-13 plan §7.4, §7.6, D9): every day at 21:00 UTC, the minute of P3's HOUSEKEEPING (P3-D22),
// so both run in the one daily wake (api-perf AP-08). Two writers keep the schedule alive, and either alone is enough:
//
//   - the `backup` recurring slice (scheduler/recurring/backup.ts): DAILY_PLAN asks it for the 21:00 rows of the next
//     26 h, so tomorrow's row exists after every HOUSEKEEPING and after every boot;
//   - the BACKUP job's own final batch (jobs/backup.ts) inserts the next day's row, after a success and after a failed
//     attempt alike, so a failed HOUSEKEEPING (or a dead slice) does not stop the backups.
//
// Both insert with `ON CONFLICT ("dedupeKey") DO NOTHING` on `backup:<day>`, so they never double a row. Nothing is
// planned with BACKUP_ENABLED off (dev): a manual run (`backup:manual:<ts>`) is the only way a dev backup happens.
import { backupDedupeKey, JOB_MAX_ATTEMPTS, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import type { Statement } from "../db/client";
import { insertStatement } from "../scheduler/daily-plan";
import type { JobRowInput, PlanWindow } from "../scheduler/recurring/types";

/** BACKUP runs at this UTC hour (D9), the HOUSEKEEPING hour. */
export const BACKUP_HOUR_UTC = 21;

const DAY_MS = 86_400_000;

function isoDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

function at21(day: string): Date {
  return new Date(`${day}T${String(BACKUP_HOUR_UTC).padStart(2, "0")}:00:00.000Z`);
}

/** Every 21:00 UTC inside [from, to]. */
export function backupTimes(window: PlanWindow): Date[] {
  const out: Date[] = [];
  for (let t = at21(isoDay(window.from)).getTime(); t <= window.to.getTime(); t += DAY_MS) {
    if (t >= window.from.getTime()) out.push(new Date(t));
  }
  return out;
}

/** The scheduled row of the day `at` falls on (runAt 21:00 UTC that day). */
export function backupRow(at: Date): JobRowInput {
  const day = isoDay(at);
  return {
    kind: "BACKUP",
    priority: JOB_PRIORITY.HOUSEKEEPING,
    payload: { v: 1, day },
    dedupeKey: backupDedupeKey(day),
    runAt: at21(day),
    maxAttempts: JOB_MAX_ATTEMPTS.BACKUP,
  };
}

/** The first 21:00 UTC strictly after `after`. */
export function nextBackupAt(after: Date): Date {
  const today = at21(isoDay(after));
  return today.getTime() > after.getTime() ? today : new Date(today.getTime() + DAY_MS);
}

/**
 * The row after the one for `day`: day + 1 at 21:00, or, when that is already past (a job that ran days late), the
 * next 21:00 after `now`, so a late run never queues an immediate second backup.
 */
export function followingRow(day: string, now: Date): JobRowInput {
  const next = new Date(at21(day).getTime() + DAY_MS);
  return backupRow(next.getTime() > now.getTime() ? next : nextBackupAt(now));
}

/** The final batch's insert of the following row (`ON CONFLICT ("dedupeKey") DO NOTHING`). */
export function followingRowStatement(day: string, now: Date): Statement {
  return insertStatement(followingRow(day, now));
}
