// The lesson slot resolvers (phase-08 plan §8.7 resolver table; S13, S16): the bodies the earlier phases' lesson slots
// call once `learn-v3` is on. P5's slots are wired by WP-9 (`lib/train/slots/*`), P6's weakness boards by the
// cross-phase patch (`resolveLessonForPattern`). Every resolver reads the cached `lessonsIndex()` (published lessons,
// tag `lessons`) and at most one statement of the viewer's rows (Q-L3/Q-L4, shared within a request); none writes.
//
//   nextLessonForPlan(viewer, {focusTheme})   the plan's lesson step (L2)          ≤ 1 statement
//   lessonCardFor(viewer, {theme, from})      summary (L3), bank caught-up (L4)     ≤ 1 statement
//   getLessonProgressSummary(viewer)          hub row (L1), LRN-1                   1 statement
//   resolveLessonForPattern(pattern)          P6 weakness rows (S16, C-07)          0 (viewer-independent, cached)
//
// The cards are P8's `LessonCard` (P5's frozen `{slug, title, minutes, href}` + `sub`); a P5 slot passes P5's shape on
// (titles fit its 80 characters).
import "server-only";
import type { LessonCard } from "@repo/contracts/http/catalog";
import { possessive } from "@repo/chess-training/lesson/sentence";
import { themePluralLabel } from "@repo/chess-training/themes";
import type { Viewer } from "@/lib/auth/viewer";
import { lessonsIndex, lessonsIndexVolume, memoByVersion, type LessonIndexRow } from "@/lib/data/catalog/volumes";
import { getCompletedLessonIds } from "@/lib/data/learn";
import type { LessonFrom } from "./progress.server";
import { themesForPattern } from "./pattern-themes";

export { getLessonProgressSummary } from "@/lib/data/learn";

/** P5's `LessonCard.title` limit (the slots that receive P8 cards keep P5's shape). */
const TITLE_MAX = 80;

/** "~4 min" input: whole minutes, 1–60. */
export function lessonMinutes(durationSec: number): number {
  return Math.min(60, Math.max(1, Math.round(durationSec / 60)));
}

/** "Morphy vs Duke Karl / Count Isouard, 1858" (the card's second line, the weakness row's sub). */
export function lessonSub(l: Pick<LessonIndexRow, "whiteName" | "blackName" | "year">): string {
  return `${l.whiteName} vs ${l.blackName}, ${l.year}`.slice(0, 90);
}

/** `/learn/lessons/<slug>?from=<from>`. */
export function lessonHref(slug: string, from: LessonFrom): string {
  return `/learn/lessons/${slug}?from=${from}`;
}

/** "Opera Game" from "The Opera Game". */
const gameName = (title: string) => title.replace(/^the\s+/i, "");

/** "forks in Morphy's Opera Game" (theme matched) or "Morphy's Opera Game". */
export function lessonCardTitle(l: Pick<LessonIndexRow, "title" | "legendShort">, theme: string | null): string {
  const game = `${possessive(l.legendShort)} ${gameName(l.title)}`;
  const title = theme ? `${themePluralLabel(theme).toLowerCase()} in ${game}` : game;
  return title.length <= TITLE_MAX ? title : `${title.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}

function cardOf(l: LessonIndexRow, title: string, from: LessonFrom): LessonCard {
  return { slug: l.slug, title, sub: lessonSub(l), minutes: lessonMinutes(l.durationSec), href: lessonHref(l.slug, from) };
}

/** `pathOrder NULLS LAST, legendOrder, id` (the resolver table's order). */
export function slotOrder(a: LessonIndexRow, b: LessonIndexRow): number {
  const pa = a.pathOrder ?? Number.MAX_SAFE_INTEGER;
  const pb = b.pathOrder ?? Number.MAX_SAFE_INTEGER;
  if (pa !== pb) return pa - pb;
  if (a.legendOrder !== b.legendOrder) return a.legendOrder - b.legendOrder;
  return BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0;
}

// ── Pure cores (lessons = the published index; done = the viewer's completed lesson ids) ─────────────────────────

/** The plan's lesson: the first path lesson not completed, else a not-completed lesson on the focus theme, else null. */
export function planLessonOf(lessons: readonly LessonIndexRow[], done: ReadonlySet<string>, focusTheme: string | null): LessonIndexRow | null {
  const open = [...lessons].filter((l) => !done.has(l.id)).sort(slotOrder);
  const path = open.find((l) => l.pathOrder !== null);
  if (path) return path;
  if (!focusTheme) return null;
  return open.find((l) => l.themes.includes(focusTheme)) ?? null;
}

/**
 * The card for a theme: the lessons tagged with `theme` in slot order, the first not completed, else the first; when
 * none is tagged, the plan's lesson (titled without the theme). Null when no lesson is left to suggest.
 */
export function lessonCardOf(
  lessons: readonly LessonIndexRow[],
  done: ReadonlySet<string>,
  theme: string,
  from: LessonFrom,
): { card: LessonCard; themeMatched: boolean } | null {
  const tagged = lessons.filter((l) => l.themes.includes(theme)).sort(slotOrder);
  const pick = tagged.find((l) => !done.has(l.id)) ?? tagged[0];
  if (pick) return { card: cardOf(pick, lessonCardTitle(pick, theme), from), themeMatched: true };
  const plan = planLessonOf(lessons, done, theme);
  return plan ? { card: cardOf(plan, lessonCardTitle(plan, null), from), themeMatched: false } : null;
}

/** P6's resolver core: the first published lesson (slot order) whose themes include the pattern's themes. */
export function lessonForPattern(lessons: readonly LessonIndexRow[], pattern: string): { slug: string; title: string; sub: string } | null {
  const themes = themesForPattern(pattern);
  if (!themes.length) return null;
  const hit = lessons.filter((l) => l.themes.some((t) => themes.includes(t))).sort(slotOrder)[0];
  return hit ? { slug: hit.slug, title: hit.title, sub: lessonSub(hit) } : null;
}

// ── Resolvers ────────────────────────────────────────────────────────────────────────────────────────────────────

/** L2 (P5 plan builder, Q-L4): the plan step's lesson card (`?from=plan`), or null. */
export async function nextLessonForPlan(viewer: Pick<Viewer, "id">, o: { focusTheme: string | null }): Promise<LessonCard | null> {
  const lessons = [...(await lessonsIndex()).values()];
  if (!lessons.length) return null;
  const pick = planLessonOf(lessons, await getCompletedLessonIds(viewer), o.focusTheme);
  return pick ? cardOf(pick, pick.title.slice(0, TITLE_MAX), "plan") : null;
}

/** L3/L4 (P5 summary, bank caught-up): the lesson card for a theme, `href` carrying `from`; null when none is left. */
export async function lessonCardFor(viewer: Pick<Viewer, "id">, o: { theme: string; from: LessonFrom }): Promise<LessonCard | null> {
  return (await lessonCardMatchFor(viewer, o))?.card ?? null;
}

/** `lessonCardFor` with whether the card's lesson carries the theme (`learn_lesson_slot_shown.theme_matched`). */
export async function lessonCardMatchFor(
  viewer: Pick<Viewer, "id">,
  o: { theme: string; from: LessonFrom },
): Promise<{ card: LessonCard; themeMatched: boolean } | null> {
  const lessons = [...(await lessonsIndex()).values()];
  if (!lessons.length) return null;
  return lessonCardOf(lessons, await getCompletedLessonIds(viewer), o.theme, o.from);
}

/**
 * S16 (P6 `lessons-for-weakness.ts`): the published lesson for a P6 `PatternKey`, or null. Viewer-independent: it is
 * computed from the `lessons`-tagged volume and memoised by that volume's version, so it costs no statement.
 */
export async function resolveLessonForPattern(pattern: string): Promise<{ slug: string; title: string; sub: string } | null> {
  const entry = await lessonsIndexVolume();
  return memoByVersion(`lessonForPattern:${pattern}`, entry.v, () => lessonForPattern(entry.data, pattern));
}
