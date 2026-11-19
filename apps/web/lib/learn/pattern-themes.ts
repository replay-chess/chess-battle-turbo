// P6 pattern keys → lesson themes (phase-08 plan §8.7 `resolveLessonForPattern`, S16 / C-07). A Lichess theme key
// ("fork", "hangingPiece") is matched against `lessons.themes` as is; an own-mistake pattern with the `rc:` prefix
// ("rc:timePressure") has no Lichess theme and maps through this table. It is empty in v1: no authored lesson teaches
// an `rc:` pattern yet, so every `rc:` key resolves to null. The owner adds rows when such a lesson exists, e.g.
// `"rc:missedCapture": ["hangingPiece"]` (keys are P6 `PatternKey`s, values Lichess theme keys of `lessons.themes`).
export const PATTERN_THEMES: Readonly<Record<string, readonly string[]>> = {};

/** The lesson themes a P6 pattern key stands for: itself for a Lichess key, the table's row for an `rc:` key. */
export function themesForPattern(pattern: string): readonly string[] {
  if (pattern.startsWith("rc:")) return PATTERN_THEMES[pattern] ?? [];
  return [pattern];
}
