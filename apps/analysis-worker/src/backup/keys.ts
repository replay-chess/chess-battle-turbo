// Backup object keys, retention and the shrink guard (phase-13 plan §8.6, D9). Pure functions; the job (jobs/backup.ts)
// and the pipeline (pgdump.ts) call them.
//
//   <prefix>/daily/<YYYY-MM-DD>.dump.age                 the scheduled copy of one UTC day
//   <prefix>/daily/<YYYY-MM-DD>-manual-<HHMMSS>.dump.age  a manual run (seed-recurring.ts --backup-now)
//   <prefix>/weekly/<YYYY>-W<ww>.dump.age                 Sundays (UTC): a server-side copy, ISO week (2027-01-03 → 2026-W53)
//   <prefix>/tmp/<jobId>-<attempt>.dump.age               the upload target before the checks pass (never locked)
//
// Retention: daily copies more than 14 days old and weekly copies more than 28 days old are deleted (belt and braces
// next to the R2 lifecycle rules, which do the real deleting); a temp object older than a day is a leftover of a
// killed attempt. "Older than" counts whole UTC days from the later of the key's own date and the object's
// `lastModified` day, and is strictly greater than the bucket-lock period (14 d daily, 28 d weekly), so every delete the
// job asks for is one the lock allows: the lock counts from the object's creation, and a copy written late (a
// `backup:<D>` row that ran on D+k after a worker outage) stays locked until D+k+14 (verify-1 correctness F2). Keys
// that match none of the shapes are never deleted. The shrink guard: when today's plain size is under
// 70 % of the previous copy's, nothing is deleted (a broken dump must not age out the good ones).

/** Daily copies kept (D9: 14 daily + 2 weekly, nothing older than 28 days). */
export const DAILY_KEEP_DAYS = 14;
/** Weekly copies kept. */
export const WEEKLY_KEEP_DAYS = 28;
/** A temp upload older than this is a leftover of an attempt that died. */
export const TMP_KEEP_MS = 24 * 3_600_000;
/** Below this share of the previous copy's plain size the run is `suspectShrink` and deletes nothing (§8.6). */
export const SHRINK_RATIO = 0.7;

const DAY_MS = 86_400_000;

export interface BackupObject {
  key: string;
  size: number;
  lastModified: Date | null;
}

function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

export function dailyPrefix(prefix: string): string {
  return `${prefix}/daily/`;
}

export function weeklyPrefix(prefix: string): string {
  return `${prefix}/weekly/`;
}

export function tmpPrefix(prefix: string): string {
  return `${prefix}/tmp/`;
}

/** The scheduled copy of one UTC day. */
export function dailyKey(prefix: string, day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(dayMs(day))) throw new Error(`dailyKey: "${day}" is not yyyy-mm-dd`);
  return `${dailyPrefix(prefix)}${day}.dump.age`;
}

/** A manual run's copy: its own key, so it never overwrites (or, under the bucket lock, collides with) the day's copy. */
export function manualKey(prefix: string, at: Date): string {
  const iso = at.toISOString();
  return `${dailyPrefix(prefix)}${iso.slice(0, 10)}-manual-${iso.slice(11, 19).replace(/:/g, "")}.dump.age`;
}

export function tmpKey(prefix: string, jobId: string, attempt: number): string {
  if (!/^\d{1,19}$/.test(jobId)) throw new Error("tmpKey: the job id is not a bigint");
  return `${tmpPrefix(prefix)}${jobId}-${attempt}.dump.age`;
}

/** ISO 8601 week of a UTC date: the week year and week number (weeks start on Monday; week 1 holds the first Thursday). */
export function isoWeek(at: Date): { year: number; week: number } {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const dow = d.getUTCDay() || 7; // Monday 1 … Sunday 7
  d.setUTCDate(d.getUTCDate() + 4 - dow); // the Thursday of this week decides the year
  const year = d.getUTCFullYear();
  const week = Math.floor((d.getTime() - Date.UTC(year, 0, 1)) / DAY_MS / 7) + 1;
  return { year, week };
}

/** `<prefix>/weekly/<YYYY>-W<ww>.dump.age` for the ISO week of `at`. */
export function weeklyKey(prefix: string, at: Date): string {
  const { year, week } = isoWeek(at);
  return `${weeklyPrefix(prefix)}${year}-W${String(week).padStart(2, "0")}.dump.age`;
}

/** Sundays (UTC) also get the weekly copy. */
export function isWeeklyDay(day: string): boolean {
  return new Date(dayMs(day)).getUTCDay() === 0;
}

/** The Sunday (UTC midnight) that ends ISO week `week` of `year`. */
export function isoWeekSundayMs(year: number, week: number): number {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const mondayOfWeek1 = jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * DAY_MS;
  return mondayOfWeek1 + (week - 1) * 7 * DAY_MS + 6 * DAY_MS;
}

export type KeyKind = "daily" | "manual" | "weekly" | "tmp" | "other";

/** What a listed key is, and the UTC day it stands for (null for `tmp` and `other`). */
export function classifyKey(prefix: string, key: string): { kind: KeyKind; dayMs: number | null } {
  const daily = dailyPrefix(prefix);
  const weekly = weeklyPrefix(prefix);
  if (key.startsWith(daily)) {
    const rest = key.slice(daily.length);
    const m = /^(\d{4}-\d{2}-\d{2})(-manual-\d{6})?\.dump\.age$/.exec(rest);
    if (!m || Number.isNaN(dayMs(m[1]!))) return { kind: "other", dayMs: null };
    return { kind: m[2] ? "manual" : "daily", dayMs: dayMs(m[1]!) };
  }
  if (key.startsWith(weekly)) {
    const m = /^(\d{4})-W(\d{2})\.dump\.age$/.exec(key.slice(weekly.length));
    if (!m) return { kind: "other", dayMs: null };
    const week = Number(m[2]);
    if (week < 1 || week > 53) return { kind: "other", dayMs: null };
    return { kind: "weekly", dayMs: isoWeekSundayMs(Number(m[1]), week) };
  }
  if (key.startsWith(tmpPrefix(prefix)) && key.endsWith(".dump.age")) return { kind: "tmp", dayMs: null };
  return { kind: "other", dayMs: null };
}

export interface RetentionPlan {
  /** Keys to delete (empty when `suspectShrink`). */
  delete: string[];
  /** The sum of every listed object's size, minus the deleted ones: `backupsTotalBytes` (§8.6 "storage total"). */
  totalBytes: number;
  /** Today's plain size is under SHRINK_RATIO of the previous copy's: nothing was selected (§8.6). */
  suspectShrink: boolean;
}

/**
 * Selects what the run deletes from the listing of `<prefix>/` (daily, weekly and tmp together). `todayPlainBytes` and
 * `previousPlainBytes` feed the shrink guard (previous null = no earlier copy: no guard). `keep` is never deleted (the
 * object this run just wrote).
 */
export function selectRetention(input: {
  prefix: string;
  objects: readonly BackupObject[];
  now: Date;
  todayPlainBytes: number;
  previousPlainBytes: number | null;
  keep?: readonly string[];
}): RetentionPlan {
  const suspectShrink = isShrunk(input.todayPlainBytes, input.previousPlainBytes);
  const todayMs = dayMs(utcDay(input.now));
  const keep = new Set(input.keep ?? []);
  const doomed: string[] = [];
  if (!suspectShrink) {
    for (const o of input.objects) {
      if (keep.has(o.key)) continue;
      const { kind, dayMs: keyDay } = classifyKey(input.prefix, o.key);
      const d = keyDay === null ? null : Math.max(keyDay, o.lastModified ? dayMs(utcDay(o.lastModified)) : keyDay);
      const ageDays = d === null ? null : Math.floor((todayMs - d) / DAY_MS);
      if ((kind === "daily" || kind === "manual") && ageDays !== null && ageDays > DAILY_KEEP_DAYS) doomed.push(o.key);
      else if (kind === "weekly" && ageDays !== null && ageDays > WEEKLY_KEEP_DAYS) doomed.push(o.key);
      else if (kind === "tmp" && o.lastModified !== null && input.now.getTime() - o.lastModified.getTime() > TMP_KEEP_MS) doomed.push(o.key);
    }
  }
  const gone = new Set(doomed);
  const totalBytes = input.objects.reduce((sum, o) => (gone.has(o.key) ? sum : sum + o.size), 0);
  return { delete: doomed.sort(), totalBytes, suspectShrink };
}

/** The shrink guard: today's plain size under SHRINK_RATIO of the previous copy's. */
export function isShrunk(todayPlainBytes: number, previousPlainBytes: number | null): boolean {
  return previousPlainBytes !== null && previousPlainBytes > 0 && todayPlainBytes < previousPlainBytes * SHRINK_RATIO;
}

/**
 * The copy the shrink guard compares against: the newest daily (or manual) key other than `exclude`, by key day then
 * `lastModified`. null when there is none.
 */
export function previousCopy(prefix: string, objects: readonly BackupObject[], exclude: readonly string[]): BackupObject | null {
  const skip = new Set(exclude);
  let best: { o: BackupObject; day: number; at: number } | null = null;
  for (const o of objects) {
    if (skip.has(o.key)) continue;
    const { kind, dayMs: d } = classifyKey(prefix, o.key);
    if ((kind !== "daily" && kind !== "manual") || d === null) continue;
    const at = o.lastModified?.getTime() ?? 0;
    if (!best || d > best.day || (d === best.day && at > best.at)) best = { o, day: d, at };
  }
  return best?.o ?? null;
}
