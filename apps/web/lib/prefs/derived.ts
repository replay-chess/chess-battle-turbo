// The derived notification columns of `user_settings` (phase-10 plan §8.10, §6.2): computed from
// `prefs.notifications` and `users."timeZone"` in the preferences PATCH transaction, in P5's W8 when the zone changes,
// by the `p10-dst` planner slice when a zone's offset moves, and by backfill B12 (scripts/backfill/prefs-derived.ts).
// Pure (Intl only, no DB, no zod at runtime), so the worker slice and the web share it.
//
//   offset(tz, at)        minutes east of UTC at instant `at` (Intl `shortOffset`)
//   nextLocal(tz, hh:mm)  the next instant at or after `from` whose local wall time in `tz` is hh:mm (a time that does
//                         not exist on a spring-forward day moves to the next day that has it)
//   reminderUtcMinute     remindersOn ? ((h·60 + m) − offset(tz, nextLocal(reminderTime))) mod 1440 : null, where
//                         remindersOn = channels.mistakes_due.push || channels.mistakes_due.email
//   quietStart/EndUtcMinute  (22:00 / 08:00 − offset at their next local occurrence) mod 1440, or null when off
//   emailOptIns / pushOptIns the channel rows switched on, as NotificationKind names, in the table's order
import {
  CHANNEL_KEYS,
  KIND_CHANNEL,
  QUIET_END,
  QUIET_START,
  REMINDER_TIME_DEFAULT,
  type ChannelKey,
  type NotificationKindName,
} from "@repo/contracts/http/notifications.plain";

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;

/** The subset of `PreferencesV1.notifications` the derivation reads (a parsed section, or the raw JSON leaves). */
export interface NotificationPrefsInput {
  channels?: Partial<Record<ChannelKey, { push?: boolean; email?: boolean } | undefined>>;
  reminderTime?: string;
  quietHours?: { enabled?: boolean };
}

export interface DerivedColumns {
  reminderUtcMinute: number | null;
  quietStartUtcMinute: number | null;
  quietEndUtcMinute: number | null;
  emailOptIns: NotificationKindName[];
  pushOptIns: NotificationKindName[];
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function offsetFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      timeZoneName: "shortOffset",
      hour: "numeric",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Is `tz` an IANA zone this runtime knows? */
export function isKnownTimeZone(tz: string): boolean {
  try {
    offsetFormatter(tz);
    return true;
  } catch {
    return false;
  }
}

/** Minutes east of UTC in `tz` at instant `at` (`GMT+5:30` → 330, `GMT-4` → −240, `GMT` → 0). */
export function offsetMinutes(tz: string, at: Date): number {
  const part =
    offsetFormatter(tz)
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = /^GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/.exec(part);
  if (!m) throw new Error(`offsetMinutes: unexpected offset "${part}" for ${tz}`);
  if (!m[1]) return 0;
  const minutes = Number(m[2]) * 60 + Number(m[3] ?? 0);
  return m[1] === "-" ? -minutes : minutes;
}

/** `"hh:mm"` → minutes after local midnight. */
export function parseLocalTime(hhmm: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!m) throw new Error(`parseLocalTime: "${hhmm}" is not hh:mm`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** The local calendar date (y, m 0-based, d) in `tz` at instant `at`. */
function localDate(tz: string, at: Date): { y: number; m: number; d: number } {
  const local = new Date(at.getTime() + offsetMinutes(tz, at) * MINUTE_MS);
  return {
    y: local.getUTCFullYear(),
    m: local.getUTCMonth(),
    d: local.getUTCDate(),
  };
}

/**
 * The next instant at or after `from` whose wall time in `tz` is `minuteOfDay` (minutes after local midnight). On a
 * day where that wall time does not exist (the spring-forward gap) the search moves on to the next day.
 */
export function nextLocal(tz: string, minuteOfDay: number, from: Date): Date {
  const start = localDate(tz, from);
  for (let i = 0; i < 4; i++) {
    const wallUtc = Date.UTC(start.y, start.m, start.d + i) + minuteOfDay * MINUTE_MS;
    // Two passes: the offset at the first guess, then at the instant it gives (settles across a transition).
    let at = wallUtc - offsetMinutes(tz, new Date(wallUtc)) * MINUTE_MS;
    at = wallUtc - offsetMinutes(tz, new Date(at)) * MINUTE_MS;
    const back = at + offsetMinutes(tz, new Date(at)) * MINUTE_MS;
    if (back !== wallUtc) continue; // a gap: this wall time does not exist that day
    if (at >= from.getTime()) return new Date(at);
  }
  throw new Error(`nextLocal: no ${minuteOfDay} min wall time in ${tz} within 4 days`);
}

const mod = (n: number) => ((n % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;

/** The UTC minute of the day at which the next local `minuteOfDay` in `tz` falls. */
export function utcMinuteOf(tz: string, minuteOfDay: number, now: Date): number {
  return mod(minuteOfDay - offsetMinutes(tz, nextLocal(tz, minuteOfDay, now)));
}

const CHANNEL_KIND: ReadonlyMap<ChannelKey, NotificationKindName> = new Map(
  (Object.entries(KIND_CHANNEL) as [NotificationKindName, ChannelKey][]).map(([kind, key]) => [key, kind]),
);

/** The NotificationKind names whose row has `channel` on, in the channel table's order. */
export function optIns(prefs: NotificationPrefsInput | null | undefined, channel: "push" | "email"): NotificationKindName[] {
  const out: NotificationKindName[] = [];
  for (const key of CHANNEL_KEYS) {
    if (prefs?.channels?.[key]?.[channel] === true) {
      const kind = CHANNEL_KIND.get(key);
      if (kind) out.push(kind);
    }
  }
  return out;
}

/**
 * Every derived column for one member. `prefs` should already carry the defaults (a parsed `NotificationPrefs`); raw
 * stored JSON with missing channel leaves reads them as off, while the reminder time and quiet hours take their
 * defaults. An unknown zone is treated as UTC.
 */
export function deriveNotificationColumns(prefs: NotificationPrefsInput | null | undefined, timeZone: string, now: Date): DerivedColumns {
  const tz = isKnownTimeZone(timeZone) ? timeZone : "UTC";
  const mistakes = prefs?.channels?.mistakes_due;
  const remindersOn = mistakes?.push === true || mistakes?.email === true;
  const quietOn = prefs?.quietHours?.enabled ?? true;
  return {
    reminderUtcMinute: remindersOn ? utcMinuteOf(tz, parseLocalTime(prefs?.reminderTime ?? REMINDER_TIME_DEFAULT), now) : null,
    quietStartUtcMinute: quietOn ? utcMinuteOf(tz, parseLocalTime(QUIET_START), now) : null,
    quietEndUtcMinute: quietOn ? utcMinuteOf(tz, parseLocalTime(QUIET_END), now) : null,
    emailOptIns: optIns(prefs, "email"),
    pushOptIns: optIns(prefs, "push"),
  };
}

/** The zones (of those given) whose UTC offset at `to` differs from the one at `from`: the `p10-dst` slice's input. */
export function zonesWithOffsetChange(zones: readonly string[], from: Date, to: Date): string[] {
  return zones.filter((tz) => isKnownTimeZone(tz) && offsetMinutes(tz, from) !== offsetMinutes(tz, to));
}
