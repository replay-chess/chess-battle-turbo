// Reminder and digest scheduling (phase-10 plan §8.10 derived columns, §8.11 planning, D9). Pure: the web's prefs
// writer derives `reminderUtcMinute` and the quiet-hours minutes with these; the worker's `p10-reminders`,
// `p10-weekly` and `p10-dst` planner slices plan their future-dated job rows with these; the reminder run builds its
// dedupe keys and copy with these. No fixed timers: every send is a job row planned while the database is awake.
import { REMINDER_SECONDS_PER_CARD } from "@repo/contracts/http/notifications.plain";
import { addCalendarDays, isoWeekKey, localDateKey, nextLocalTime, offsetMinutes, parseHhMm, utcDateKey, wallClock } from "./zone";

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;
/** The planner's wake cap (`REMINDER_MAX_RUNS_PER_DAY`). */
export const REMINDER_MAX_RUNS_PER_DAY = 24;
/** Quiet hours `[22:00, 08:00)` local (fixed in v1). */
export const QUIET_START_MINUTE = 22 * 60;
export const QUIET_END_MINUTE = 8 * 60;
/** Weekly digest: Sunday 18:00 local. */
export const WEEKLY_WEEKDAY = 6;
export const WEEKLY_LOCAL_TIME = "18:00";

const mod = (n: number, m: number) => ((n % m) + m) % m;

/**
 * `reminderUtcMinute` (§8.10): the UTC minute of day at which the member's next local `reminderTime` falls,
 * `((h·60 + m) − offset(tz, nextLocal(reminderTime))) mod 1440`; null when reminders are off. Computed at the next
 * occurrence, so a DST change before it is already applied (the `p10-dst` slice recomputes the rest).
 */
export function reminderUtcMinute(timeZone: string, reminderTime: string, at: Date, remindersOn = true): number | null {
  if (!remindersOn) return null;
  const { h, min } = parseHhMm(reminderTime);
  const next = nextLocalTime(timeZone, reminderTime, at, true);
  return mod(h * 60 + min - offsetMinutes(timeZone, next), DAY_MINUTES);
}

/**
 * The quiet window as UTC minutes of day (null when quiet hours are off): each boundary at the zone's offset at its
 * next local occurrence, the same rule as `reminderUtcMinute` (and as the prefs writer's `WEB/lib/prefs/derived.ts`;
 * the unit test pins the two together).
 */
export function quietUtcMinutes(
  timeZone: string,
  at: Date,
  enabled = true,
): { quietStartUtcMinute: number; quietEndUtcMinute: number } | null {
  if (!enabled) return null;
  const boundary = (minuteOfDay: number) => {
    const hhmm = `${String(Math.floor(minuteOfDay / 60)).padStart(2, "0")}:${String(minuteOfDay % 60).padStart(2, "0")}`;
    return mod(minuteOfDay - offsetMinutes(timeZone, nextLocalTime(timeZone, hhmm, at, true)), DAY_MINUTES);
  };
  return { quietStartUtcMinute: boundary(QUIET_START_MINUTE), quietEndUtcMinute: boundary(QUIET_END_MINUTE) };
}

/** True when the zone's offset differs anywhere inside `[from, to)` (sampled hourly and at both ends): the DST pass. */
export function offsetChangesWithin(timeZone: string, from: Date, to: Date): boolean {
  const first = offsetMinutes(timeZone, from);
  for (let t = from.getTime() + 60 * MINUTE_MS; t < to.getTime(); t += 60 * MINUTE_MS) {
    if (offsetMinutes(timeZone, t) !== first) return true;
  }
  return offsetMinutes(timeZone, to.getTime() - 1) !== first;
}

/**
 * Every instant inside `[from, to)` at which the wall clock in `timeZone` shows `hhmm`, in order (a day whose `hhmm`
 * falls into a DST gap gives the first valid instant after it, as `nextLocalTime`). The p10-dst slice compares these
 * with the stored UTC minute on the days a zone changes its offset.
 */
export function localOccurrences(timeZone: string, hhmm: string, from: Date, to: Date): Date[] {
  const out: Date[] = [];
  for (let t = nextLocalTime(timeZone, hhmm, from, true); t.getTime() < to.getTime(); t = nextLocalTime(timeZone, hhmm, t)) {
    out.push(t);
  }
  return out;
}

/** The UTC minute of day of an instant. */
export function utcMinuteOf(at: Date): number {
  return at.getUTCHours() * 60 + at.getUTCMinutes();
}

/** Every instant inside `[from, to)` whose UTC minute of day is `minute`, in order. */
export function runsOfMinute(minute: number, from: Date, to: Date): Date[] {
  if (!Number.isInteger(minute) || minute < 0 || minute >= DAY_MINUTES) throw new RangeError(`not a minute of day: ${minute}`);
  const out: Date[] = [];
  const dayStart = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  for (let t = dayStart + minute * MINUTE_MS; t < to.getTime(); t += DAY_MINUTES * MINUTE_MS) {
    if (t >= from.getTime()) out.push(new Date(t));
  }
  return out;
}

/** The next instant inside `[from, to)` whose UTC minute of day is `minute`, or null. */
export function nextRunOfMinute(minute: number, from: Date, to: Date): Date | null {
  return runsOfMinute(minute, from, to)[0] ?? null;
}

export interface ReminderMinuteGroup {
  /** The minute the run fires at: the latest of `minutes`. */
  minute: number;
  /** The reminder minutes it serves, ascending. */
  minutes: number[];
  members: number;
  /** How late the earliest absorbed minute goes out (0 when nothing was merged). */
  lagMinutes: number;
}

/**
 * §8.11 wake cap over the day's distinct reminder minutes (the planner's `GROUP BY "reminderUtcMinute"`, which reads
 * every minute, not only the window's): above `cap`, the closest neighbours merge, the later minute absorbing the
 * earlier one (so a reminder is never early; equal gaps merge the earliest pair first) until `cap` minutes remain.
 * Deciding this per day rather than per window makes the plan the same for one 26-h window as for 26 1-h windows.
 */
export function mergeReminderMinutes(counts: readonly { minute: number; n: number }[], cap = REMINDER_MAX_RUNS_PER_DAY): ReminderMinuteGroup[] {
  const byMinute = new Map<number, number>();
  for (const { minute, n } of counts) {
    if (!Number.isInteger(minute) || minute < 0 || minute >= DAY_MINUTES) throw new RangeError(`not a minute of day: ${minute}`);
    if (n >= 1) byMinute.set(minute, (byMinute.get(minute) ?? 0) + n);
  }
  const groups = [...byMinute].sort((a, b) => a[0] - b[0]).map(([minute, n]) => ({ minutes: [minute], members: n }));
  while (groups.length > Math.max(1, cap)) {
    let best = 0;
    for (let i = 1; i < groups.length - 1; i++) {
      const gap = groups[i + 1]!.minutes.at(-1)! - groups[i]!.minutes.at(-1)!;
      const bestGap = groups[best + 1]!.minutes.at(-1)! - groups[best]!.minutes.at(-1)!;
      if (gap < bestGap) best = i;
    }
    const earlier = groups[best]!;
    const later = groups[best + 1]!;
    later.minutes = [...earlier.minutes, ...later.minutes];
    later.members += earlier.members;
    groups.splice(best, 1);
  }
  return groups.map((g) => {
    const minute = g.minutes.at(-1)!;
    return { minute, minutes: g.minutes, members: g.members, lagMinutes: minute - g.minutes[0]! };
  });
}

/** `jobs.dedupeKey` of a reminder run: `rem:<UTC date>:<m>`. */
export function reminderRunDedupeKey(runAt: Date, minute: number): string {
  return `rem:${utcDateKey(runAt)}:${minute}`;
}

export interface PlannedReminderRun extends ReminderMinuteGroup {
  runAt: Date;
  /** `rem:<UTC date>:<minute>` (`jobs.dedupeKey`, so a re-plan inserts nothing new). */
  dedupeKey: string;
}

/**
 * §8.11 planning: one NOTIFY_REMINDERS run per occurrence inside `[from, to)` of each reminder minute left after the
 * wake cap (`mergeReminderMinutes`), ordered by `runAt`. A run serves its own minute and the earlier minutes merged
 * into it (`minutes`, for the run's `WHERE "reminderUtcMinute" = ANY(...)`).
 */
export function planReminderRuns(
  counts: readonly { minute: number; n: number }[],
  from: Date,
  to: Date,
  cap = REMINDER_MAX_RUNS_PER_DAY,
): PlannedReminderRun[] {
  const runs: PlannedReminderRun[] = [];
  for (const group of mergeReminderMinutes(counts, cap)) {
    for (const runAt of runsOfMinute(group.minute, from, to)) {
      runs.push({ ...group, minutes: [...group.minutes], runAt, dedupeKey: reminderRunDedupeKey(runAt, group.minute) });
    }
  }
  return runs.sort((a, b) => a.runAt.getTime() - b.runAt.getTime() || a.minute - b.minute);
}

/** `Notification.dedupeKey` of a reminder: one per member and local date (`mistakes_due:<ref>:<localDate>`). */
export function reminderDedupeKey(userRef: string, runAt: Date, timeZone: string): string {
  return `mistakes_due:${userRef}:${localDateKey(runAt, timeZone)}`;
}

/** Minutes a session of `due` cards takes at 36 s a card, rounded up. */
export function reminderMinutes(due: number): number {
  return Math.ceil((Math.max(0, due) * REMINDER_SECONDS_PER_CARD) / 60);
}

/** "6 mistakes are due. About 4 minutes." (§8.11, the board's copy). */
export function reminderBody(due: number): string {
  const n = Math.max(0, Math.floor(due));
  const minutes = reminderMinutes(n);
  return `${n} ${n === 1 ? "mistake is" : "mistakes are"} due. About ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

/** True when `at` is Sunday 18:xx in `timeZone` (the weekly digest's local send hour). */
export function isWeeklySendHour(at: Date, timeZone: string): boolean {
  const w = wallClock(at, timeZone);
  return w.weekday === WEEKLY_WEEKDAY && w.h === 18;
}

/** The weekly digest instant for `timeZone` inside `[from, to)` (Sunday 18:00 local), or null. */
export function weeklyRunAt(timeZone: string, from: Date, to: Date): Date | null {
  let at = nextLocalTime(timeZone, WEEKLY_LOCAL_TIME, from, true);
  for (let i = 0; i < 8 && at.getTime() < to.getTime(); i++) {
    if (wallClock(at, timeZone).weekday === WEEKLY_WEEKDAY) return at;
    at = nextLocalTime(timeZone, WEEKLY_LOCAL_TIME, at);
  }
  return null;
}

/** `Notification.dedupeKey` of a weekly digest: one per member and ISO week of the local date. */
export function weeklyDedupeKey(userRef: string, at: Date, timeZone: string): string {
  const w = wallClock(at, timeZone);
  return `weekly_progress:${userRef}:${isoWeekKey(w.y, w.m, w.d)}`;
}

/**
 * The member's local training day for the reminder run's "already trained today" filter: P5's training day starts at
 * `dayStartHour` local (decisions: 04:00 default), so 02:00 local still belongs to yesterday.
 */
export function localTrainingDay(at: Date, timeZone: string, dayStartHour: number): string {
  const w = wallClock(at, timeZone);
  const day = w.h < dayStartHour ? addCalendarDays(w.y, w.m, w.d, -1) : { y: w.y, m: w.m, d: w.d };
  return `${String(day.y).padStart(4, "0")}-${String(day.m).padStart(2, "0")}-${String(day.d).padStart(2, "0")}`;
}
