// Reminder-time wording on Settings › Notifications and in the prompt's "granted" toast (phase-10 plan §4.10, §4.11):
// "Reminders are on. Next one today at 19:00." The member's zone is `users."timeZone"` (P5), never the device's.
// Pure (Intl only); reminder.test.ts.

/** The local "HH:MM" of `at` in `timeZone` (24-hour clock). */
export function localHhMm(timeZone: string, at: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h}:${m}`;
}

/** The local calendar day "YYYY-MM-DD" of `at` in `timeZone`. */
export function localDay(timeZone: string, at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map((v) => Number.parseInt(v, 10));
  return (h ?? 0) * 60 + (m ?? 0);
};

/** "today at 19:00" while the time is still ahead today in the member's zone, otherwise "tomorrow at 19:00". */
export function nextReminderLabel(reminderTime: string, timeZone: string, now: Date): string {
  return minutesOf(reminderTime) > minutesOf(localHhMm(timeZone, now)) ? `today at ${reminderTime}` : `tomorrow at ${reminderTime}`;
}

/** The label of a server instant (`nextReminderAt` of ME-9b): "today at 19:00" / "tomorrow at 19:00" / "on 12 Dec at 19:00". */
export function reminderInstantLabel(iso: string, timeZone: string, now: Date): string {
  const at = new Date(iso);
  const time = localHhMm(timeZone, at);
  const day = localDay(timeZone, at);
  if (day === localDay(timeZone, now)) return `today at ${time}`;
  if (day === localDay(timeZone, new Date(now.getTime() + 86_400_000))) return `tomorrow at ${time}`;
  const date = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" }).format(at);
  return `on ${date} at ${time}`;
}

/**
 * The toast after push was turned on (§4.11 `granted`). With the daily reminder on: the next one (the server's instant
 * when it gave one, else the next local occurrence); with it off: push is simply on.
 */
export function grantedToastText(opts: { remindersOn: boolean; reminderTime: string; timeZone: string; nextReminderAt: string | null; now: Date }): string {
  if (!opts.remindersOn) return "Push is on for this browser.";
  const label = opts.nextReminderAt ? reminderInstantLabel(opts.nextReminderAt, opts.timeZone, opts.now) : nextReminderLabel(opts.reminderTime, opts.timeZone, opts.now);
  return `Reminders are on. Next one ${label}.`;
}
