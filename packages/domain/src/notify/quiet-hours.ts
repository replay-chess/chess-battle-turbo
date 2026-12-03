// Quiet hours (phase-10 plan §8.11): local window `[22:00, 08:00)`. A notification whose local send time falls inside
// is deferred to the next 08:00 local (the dispatcher moves its `runAt` and plans a NOTIFY_DISPATCH row then), except
// the kinds and media the dispatch table exempts (TOURNAMENT_STARTING, ACCOUNT, the TRIAL_ENDING and PAYMENT_FAILED
// emails, TEST). Reminder times 08:00 and 21:30 lie outside the window by construction.
import type { NotificationKindName } from "@repo/contracts/http/notifications.plain";
import { DISPATCH_RULES, type Medium } from "./dispatch-rules";
import { QUIET_END_MINUTE, QUIET_START_MINUTE } from "./schedule";
import { nextLocalTime, wallClock } from "./zone";

/** True when the local wall-clock time of `at` in `timeZone` lies in `[22:00, 08:00)`. */
export function isQuietTime(at: Date, timeZone: string): boolean {
  const w = wallClock(at, timeZone);
  const minute = w.h * 60 + w.min;
  return minute >= QUIET_START_MINUTE || minute < QUIET_END_MINUTE;
}

/** Whether quiet hours apply to this kind on this medium (the §8.11 table's "Respects quiet hours" column). */
export function respectsQuietHours(kind: NotificationKindName, medium: Medium): boolean {
  return DISPATCH_RULES[kind].quiet[medium];
}

export type QuietDecision = { defer: false } | { defer: true; runAt: Date };

/**
 * The dispatcher's quiet-hours check for one medium of one notification about to be sent at `at`. `enabled` is the
 * member's `prefs.notifications.quietHours.enabled`.
 */
export function quietHoursDecision(input: {
  kind: NotificationKindName;
  medium: Medium;
  at: Date;
  timeZone: string;
  enabled: boolean;
}): QuietDecision {
  if (!input.enabled || !respectsQuietHours(input.kind, input.medium)) return { defer: false };
  if (!isQuietTime(input.at, input.timeZone)) return { defer: false };
  return { defer: true, runAt: nextLocalTime(input.timeZone, "08:00", input.at) };
}
