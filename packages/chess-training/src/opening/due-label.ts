// When an opening line comes back (phase-08 plan §8.8 `dueLabel`, S11 "In your review queue · {dueLabel}", the Train
// hub's "Next due {dueLabel}"). Server-side with the opening grade (LRN-3 and the hub format it in `User.timeZone`,
// R-03); it imports no ts-fsrs itself. Formatted by P5's `labels.ts`. Since the merge with Phase 6 the day word is the
// calendar date of the due instant (P6 FIX-5 item B: a word with a clock time is never a training-day word), so at
// 01:00 Sunday the 08:00 Sunday release is "Today 08:00".
//
//   "Tomorrow 08:00"   the next calendar day
//   "Fri 08:00"        within 6 days
//   "Nov 6"            beyond
//   "Today 14:35"      later the same calendar day (a learning step after an Again in the runner)
//   "Now"              already due
import { atLabel, clockDayLabel, WEEKDAYS_SHORT, type DayWordOptions } from "../labels";

export type DueLabelOptions = Pick<DayWordOptions, "dayStartHour" | "todayKey">;

/** The opening card's due, from the member's side. */
export function openingDueLabel(due: Date, now: Date, timeZone: string, opts: DueLabelOptions = {}): string {
  if (due.getTime() <= now.getTime()) return "Now";
  // A day word next to a clock time is the calendar date of that instant in the member's zone (P6 FIX-5 item B,
  // `clockDayLabel`): at 01:00 Sunday the 08:00 Sunday release is "Today 08:00", whatever the training-day start.
  void opts;
  const day = clockDayLabel(due, now, timeZone);
  const withTime = day === "Today" || day === "Tomorrow" || (WEEKDAYS_SHORT as readonly string[]).includes(day);
  return withTime ? `${day} ${atLabel(due, timeZone)}` : day;
}

/** "In your review queue · Fri 08:00" (the drill's `complete_member` line, S11). */
export function reviewQueueLine(dueLabel: string): string {
  return `Line complete. In your review queue · ${dueLabel}.`;
}

/** "Next due Fri 08:00" for the hub row when no line is due; null when the member has no opening card. */
export function nextDueLine(nextDue: Date | null, now: Date, timeZone: string, opts: DueLabelOptions = {}): string | null {
  return nextDue ? `Next due ${openingDueLabel(nextDue, now, timeZone, opts)}` : null;
}
