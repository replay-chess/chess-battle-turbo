// The `?debugReminder=1` test hook (lib/test-hooks/registry.ts `debug-reminder`; phase-10 plan §1 owner step 9, §7.11):
// on a non-production app, Settings › Notifications adds a "+20 min" reminder time, the local time 20 minutes from
// now in the member's zone (rounded up to the next whole minute), so the reminder pipeline can be watched within one
// session. Outside non-production apps (isNonProdApp() false) the parameter is ignored. Proof: debug-reminder.test.ts.
import { REMINDER_TIMES } from "@repo/contracts/http/notifications.plain";
import { localHhMm } from "./reminder";

export const DEBUG_REMINDER_PARAM = "debugReminder";
export const DEBUG_REMINDER_AHEAD_MIN = 20;

/** The hook is on only for `?debugReminder=1` on a non-production app. */
export function debugReminderEnabled(param: string | string[] | null | undefined, nonProdApp: boolean): boolean {
  return nonProdApp && param === "1";
}

/** The local "HH:MM" `aheadMin` minutes from now, rounded up to a whole minute. */
export function debugReminderTime(timeZone: string, now: Date, aheadMin = DEBUG_REMINDER_AHEAD_MIN): string {
  const ms = now.getTime() + aheadMin * 60_000;
  const rounded = Math.ceil(ms / 60_000) * 60_000;
  return localHhMm(timeZone, new Date(rounded));
}

export type ReminderOption = { value: string; label: string };

/**
 * The reminder select's options: the four product times, the debug time when the hook is on ("+20 min · 14:20"), and
 * the stored time when it is none of those (a debug time saved earlier) so the select always shows the stored value.
 */
export function reminderOptions(current: string, debugTime: string | null): ReminderOption[] {
  const out: ReminderOption[] = REMINDER_TIMES.map((t) => ({ value: t, label: t }));
  if (debugTime && !out.some((o) => o.value === debugTime)) out.push({ value: debugTime, label: `+${DEBUG_REMINDER_AHEAD_MIN} min · ${debugTime}` });
  if (!out.some((o) => o.value === current)) out.push({ value: current, label: current });
  return out;
}

/** A product reminder time (the analytics enum `reminder_time_changed.time`); debug times are not reported. */
export function isProductReminderTime(value: string): value is (typeof REMINDER_TIMES)[number] {
  return (REMINDER_TIMES as readonly string[]).includes(value);
}
