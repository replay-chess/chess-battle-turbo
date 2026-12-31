// The pure parts of the legend page's islands (phase-08 plan S6, D8-11, D8-18): reading the legend's row of an `LRN-1`
// answer without zod, the pill text, the member's lesson target and the play label. No React, no client-only import:
// the server page (the play label) and the islands share it.
import type { LessonProgressSummary } from "@repo/contracts/http/learn";

// ── S6 ────────────────────────────────────────────────────────────────────

export type LegendProgress = { done: number; total: number; nextSlug: string | null };

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The legend's row of an `LRN-1` answer, checked by hand (no zod in a public chunk, §9.5): null for any other shape,
 * so a contract drift hides the pill instead of breaking the page.
 */
export function pickLegendProgress(summary: unknown, legendSlug: string): LegendProgress | null {
  const legends = (summary as Partial<LessonProgressSummary> | null)?.legends;
  if (!Array.isArray(legends)) return null;
  const row = legends.find((l) => l && typeof l === "object" && l.legendSlug === legendSlug);
  if (!row) return null;
  const { done, total, nextSlug } = row;
  if (!Number.isInteger(done) || !Number.isInteger(total) || done < 0 || total < 0 || done > total) return null;
  if (nextSlug !== null && (typeof nextSlug !== "string" || !SLUG_RE.test(nextSlug))) return null;
  return { done, total, nextSlug };
}

/** " · 2 of 5". */
export function progressPill(p: LegendProgress): string {
  return ` · ${p.done} of ${p.total}`;
}

/** The lesson a member continues with (`nextSlug`, else the first lesson), opened from the legend page (D8-11). */
export function memberLessonHref(firstLessonSlug: string, progress: LegendProgress | null): string {
  return `/learn/lessons/${progress?.nextSlug ?? firstLessonSlug}?from=legend`;
}

/** D8-18: "Play as Morphy", or "Play This Position" for a living legend. */
export function playAsLabel(legendShort: string, living: boolean): string {
  return living ? "Play This Position" : `Play as ${legendShort}`;
}

/** The non-member labels of the hero CTA (S6: "Start Your 7-day Free Trial to Play"; lapsed keeps "Renew"). */
export const HERO_NON_MEMBER_LABELS = { out: "Start Your 7-day Free Trial to Play", none: "Start Your 7-day Free Trial to Play" } as const;
