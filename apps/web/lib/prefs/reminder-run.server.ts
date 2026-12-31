// The settings side of "no fixed timers" (phase-10 plan D9, §7.3 ME-3b / W8, §8.11): when a preferences PATCH or a
// time-zone change moves a member's reminder minute and the next occurrence of the new minute falls inside the next
// 26 hours (the planner's window, which already planned the old minute), this upserts that minute's NOTIFY_REMINDERS
// row (`rem:<UTC date>:<minute>`, kept when it exists) and kicks the worker with `runAt`, so the worker's in-memory
// next wake moves earlier without a query. Runs inside `after()`, only for members with `account-v3` on, and never
// throws (a lost upsert is healed by the next daily planner run). Server code (route `after()` tasks); no
// `server-only` guard so the integration tests import it like lib/notify/jobs.server.ts.
import { nextRunOfMinute } from "@repo/domain/notify/schedule";
import { logger } from "@/lib/logger";
import { kickAt, notifyRemindersJobSql, runJobSql, type P10Job, type RawQueryClient } from "@/lib/notify/jobs.server";

/** The planner's look-ahead: a change whose next run is further away is planned by the daily run itself. */
export const REMINDER_UPSERT_WINDOW_MS = 26 * 60 * 60 * 1000;

/** The next run of `minute` (UTC minute of day) inside the window, or null. */
export function nextReminderRun(minute: number, now: Date): Date | null {
  return nextRunOfMinute(minute, now, new Date(now.getTime() + REMINDER_UPSERT_WINDOW_MS));
}

/** Whether a write that stored `next` (and had `previous`) needs its own row: reminders on and the minute moved. */
export function reminderMinuteMoved(previous: number | null, next: number | null): next is number {
  return next !== null && next !== previous;
}

export interface ReminderRunDeps {
  db: RawQueryClient;
  kick?: typeof kickAt;
}

/** Upserts the row for the next run of `minute` and kicks the worker. Returns the row (null: outside the window). */
export async function upsertReminderRun(minute: number, now: Date, deps: ReminderRunDeps): Promise<P10Job | null> {
  const runAt = nextReminderRun(minute, now);
  if (!runAt) return null;
  try {
    const job = await runJobSql(deps.db, notifyRemindersJobSql(minute, runAt));
    await (deps.kick ?? kickAt)(runAt, "notify");
    return job;
  } catch (err) {
    logger.warn(`prefs: reminder run upsert failed (${err instanceof Error ? err.name : "unknown"})`);
    return null;
  }
}
