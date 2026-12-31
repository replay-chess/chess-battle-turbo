// Time-zone arithmetic for the P10 notification rules (phase-10 plan §8.10, §8.11, §8.17): the wall clock of an instant
// in a zone, the zone's offset, and the instant at which a zone's wall clock shows a given time. Pure (Intl only), no
// database, no network, so the web (prefs derived columns, producers), the worker (planner slices, dispatcher) and the
// unit tests share one implementation. Self-contained on purpose: @repo/domain does not depend on
// @repo/chess-training, whose `tz.ts` follows the same two-pass method (its plan §8.4).
//
// This module is imported by path (`@repo/domain/notify/zone`); it is pure, so it carries no `server-only` guard.

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export interface WallClock {
  y: number;
  m: number;
  d: number;
  h: number;
  min: number;
  s: number;
  /** 0 = Monday … 6 = Sunday. */
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** True for an IANA zone the runtime knows. */
export function isValidTimeZone(timeZone: string | null | undefined): timeZone is string {
  if (!timeZone) return false;
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The zone to compute with: the member's `User.timeZone` when valid, else UTC. */
export function zoneOrUtc(timeZone: string | null | undefined): string {
  return isValidTimeZone(timeZone) ? timeZone : "UTC";
}

/** The wall clock of `at` in `timeZone`. */
export function wallClock(at: Date | number, timeZone: string): WallClock {
  const t = typeof at === "number" ? at : at.getTime();
  const out = { y: 0, m: 0, d: 0, h: 0, min: 0, s: 0 };
  for (const p of formatter(timeZone).formatToParts(new Date(t))) {
    if (p.type === "year") out.y = Number(p.value);
    else if (p.type === "month") out.m = Number(p.value);
    else if (p.type === "day") out.d = Number(p.value);
    else if (p.type === "hour") out.h = Number(p.value) % 24;
    else if (p.type === "minute") out.min = Number(p.value);
    else if (p.type === "second") out.s = Number(p.value);
  }
  const weekday = (new Date(Date.UTC(out.y, out.m - 1, out.d)).getUTCDay() + 6) % 7;
  return { ...out, weekday };
}

/** Minutes east of UTC at `at` (+05:30 → 330, −04:00 → −240, Chatham summer → 825). */
export function offsetMinutes(timeZone: string, at: Date | number): number {
  const t = typeof at === "number" ? at : at.getTime();
  const w = wallClock(t, timeZone);
  const wall = Date.UTC(w.y, w.m - 1, w.d, w.h, w.min, w.s);
  const whole = t - (((t % 1000) + 1000) % 1000);
  return Math.round((wall - whole) / MINUTE_MS);
}

function sameWall(t: number, timeZone: string, y: number, m: number, d: number, h: number, min: number): boolean {
  const w = wallClock(t, timeZone);
  return w.y === y && w.m === m && w.d === d && w.h === h && w.min === min;
}

/**
 * The instant at which the wall clock in `timeZone` shows `y-m-d h:min`. An ambiguous (fall-back) time gives the
 * earlier instant; a time inside a spring-forward gap gives the first valid instant after the gap.
 */
export function zonedToUtc(y: number, m: number, d: number, h: number, min: number, timeZone: string): Date {
  const guess = Date.UTC(y, m - 1, d, h, min);
  const o1 = offsetMinutes(timeZone, guess) * MINUTE_MS;
  const t1 = guess - o1;
  const o2 = offsetMinutes(timeZone, t1) * MINUTE_MS;
  const primary = o1 === o2 ? t1 : guess - o2;
  const before = guess - offsetMinutes(timeZone, guess - DAY_MS) * MINUTE_MS;
  const after = guess - offsetMinutes(timeZone, guess + DAY_MS) * MINUTE_MS;
  const valid = [primary, before, after].filter((t) => sameWall(t, timeZone, y, m, d, h, min));
  if (valid.length > 0) return new Date(Math.min(...valid));
  // Inside a gap: the transition between the two readings, to the minute.
  let lo = Math.min(before, after);
  let hi = Math.max(before, after);
  const oLo = offsetMinutes(timeZone, lo);
  while (hi - lo > MINUTE_MS) {
    const mid = lo + Math.floor((hi - lo) / 2 / MINUTE_MS) * MINUTE_MS;
    if (mid === lo) break;
    if (offsetMinutes(timeZone, mid) === oLo) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}

/** Parses "HH:MM" (00:00-23:59). */
export function parseHhMm(value: string): { h: number; min: number } {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) throw new RangeError(`not an HH:MM time: ${value}`);
  return { h: Number(m[1]), min: Number(m[2]) };
}

/** Calendar arithmetic on a date (no zone involved). */
export function addCalendarDays(y: number, m: number, d: number, n: number): { y: number; m: number; d: number } {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/**
 * The first instant strictly after `after` (or at it when `inclusive`) when the wall clock in `timeZone` shows
 * `hh:mm`. Skips a day where `hh:mm` does not exist (it falls into a DST gap) to the first valid instant after it.
 */
export function nextLocalTime(timeZone: string, hhmm: string, after: Date, inclusive = false): Date {
  const { h, min } = parseHhMm(hhmm);
  const w = wallClock(after, timeZone);
  for (let i = 0; i < 3; i++) {
    const day = addCalendarDays(w.y, w.m, w.d, i);
    const at = zonedToUtc(day.y, day.m, day.d, h, min, timeZone);
    if (inclusive ? at.getTime() >= after.getTime() : at.getTime() > after.getTime()) return at;
  }
  // Unreachable: three consecutive days always contain the next occurrence.
  throw new Error("nextLocalTime: no occurrence within three days");
}

/** "YYYY-MM-DD" of `at` in `timeZone` (the member's local date). */
export function localDateKey(at: Date, timeZone: string): string {
  const w = wallClock(at, timeZone);
  return `${String(w.y).padStart(4, "0")}-${String(w.m).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
}

/** "YYYY-MM-DD" of `at` in UTC. */
export function utcDateKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** ISO-8601 week of a calendar date: "2026-W48". */
export function isoWeekKey(y: number, m: number, d: number): string {
  const thursdayOf = (t: Date): Date => {
    const out = new Date(t.getTime());
    out.setUTCDate(out.getUTCDate() - ((out.getUTCDay() + 6) % 7) + 3);
    return out;
  };
  const thursday = thursdayOf(new Date(Date.UTC(y, m - 1, d)));
  const weekYear = thursday.getUTCFullYear();
  const week1Thursday = thursdayOf(new Date(Date.UTC(weekYear, 0, 4)));
  const week = 1 + Math.round((thursday.getTime() - week1Thursday.getTime()) / (7 * DAY_MS));
  return `${weekYear}-W${String(week).padStart(2, "0")}`;
}

/** "12 Nov 2026" in `locale` (default en-GB) and `timeZone`. */
export function formatDayMonthYear(at: Date, timeZone: string, locale = "en-GB"): string {
  try {
    return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(at);
  }
}
