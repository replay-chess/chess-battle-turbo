// The legend-lesson slot of the Weakness Profile (phase-06 plan §7.6, critique C-07): the hand-off to P8.
//
// P6 builds every place a lesson renders (a row's LessonLink, the drill config's lesson row, the week plan's third
// row) and this one lookup, which Phase 8 now answers from its published lessons. `getWeakness()` calls it once per payload row
// (the week plan's lesson is the top row's). P8 replaces the body with a lookup over its cached lesson content
// (`unstable_cache`, tag `lessons`) through `Lesson.themes`, and must keep `weakness-lessons.contract.test.ts` green:
// the same signature, and a payload with lessons that still parses and stays under 8 KB.
import type { PatternKey, WeaknessLesson } from "@repo/contracts/http/weakness";

export type ResolvedLesson = WeaknessLesson;

/** The lookup behind a lesson slot: one pattern key in, a published lesson or null out. */
export type LessonResolver = (pattern: PatternKey) => Promise<ResolvedLesson | null>;

/**
 * The legend lesson that teaches `pattern`, or null. Since the P6/P8 merge this is Phase 8's lookup over its cached
 * lesson volume (`lib/learn/slots.server.ts`: viewer-independent, memoised by the volume's version, no statement). It is
 * loaded on first use so that the plain-node P6 paths and tests, which never ask for a lesson, do not load the catalogue.
 */
export async function resolveLessonForPattern(pattern: PatternKey): Promise<ResolvedLesson | null> {
  const { resolveLessonForPattern: resolve } = await import("@/lib/learn/slots.server");
  return resolve(pattern);
}

/**
 * One lookup per distinct pattern, in parallel: `{pattern: lesson | null}` (the payload's `lessons` input). With
 * `on` false (the viewer has no `learn-v3`, phase-08 plan S16) every slot is null and nothing is looked up.
 */
export async function resolveLessons(
  patterns: readonly PatternKey[],
  on = true,
  resolve: LessonResolver = resolveLessonForPattern,
): Promise<Record<string, ResolvedLesson | null>> {
  const unique = [...new Set(patterns)];
  if (!on) return Object.fromEntries(unique.map((p) => [p, null]));
  const found = await Promise.all(unique.map((p) => resolve(p)));
  return Object.fromEntries(unique.map((p, i) => [p, found[i] ?? null]));
}
