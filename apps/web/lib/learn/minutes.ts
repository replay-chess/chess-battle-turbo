/** "~4 min": whole minutes of a lesson, 1–60. */
export function lessonMinutes(durationSec: number): number {
  return Math.min(60, Math.max(1, Math.round(durationSec / 60)));
}
