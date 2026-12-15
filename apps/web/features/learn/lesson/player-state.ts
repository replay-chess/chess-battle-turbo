// The lesson player's pure helpers (phase-08 plan S7, §5.3 S7): the initial state (a new run, or a resume at the row's
// last ply with that run's earlier answers kept: the server keeps the same ones), the player lines' initials, the
// phone title, and the merge of an LRN-2 answer into the cached LRN-1 summary. No React, no CSS (unit-tested in node).
import type { LessonPayload, LessonProgressOut, LessonProgressSummary } from "@repo/contracts/http/learn";
import { initLessonState, resumePoint, type LessonState } from "@repo/chess-training/lesson/machine";
import { countResults, type CheckpointResult } from "@repo/chess-training/lesson/stars";

/** The member's row as the page hands it over (S7: the resume point and that run's answers). */
export type LessonProgressProp = {
  status: "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED";
  lastPly: number | null;
  contentVersion: number;
  checkpoints: Record<string, CheckpointResult>;
} | null;

/** "DB" for "Duke of Brunswick & Count Isouard", "PM" for "Paul Morphy": the first and last capitalised words. */
export function initialsOf(name: string): string {
  const words = name.split(/[\s&/,]+/).filter((w) => /^\p{Lu}/u.test(w));
  const first = words[0]?.[0] ?? name[0] ?? "?";
  const last = words.length > 1 ? words[words.length - 1]![0] : "";
  return `${first}${last ?? ""}`.toUpperCase();
}

/** "Opera Game" from "The Opera Game" (the phone title). */
export function shortTitle(title: string): string {
  return title.replace(/^the\s+/i, "");
}

/** The initial state: a new run, or a resume at the row's last ply with that run's earlier answers kept. */
export function initialLessonState(payload: LessonPayload, progress: LessonProgressProp, runId: string, now: number): LessonState {
  const resume = resumePoint(progress, payload);
  const base = initLessonState(payload, { runId, now, resume });
  if (!resume || !progress) return base;
  const results: Record<number, CheckpointResult> = {};
  for (const [ply, result] of Object.entries(progress.checkpoints)) if (Number(ply) <= base.pl) results[Number(ply)] = result;
  const counts = countResults(results);
  return { ...base, results, hints: counts.hints, shown: counts.shown, firstTry: counts.firstTry };
}

// ── Hints used before leaving (2026-12-15 staging: a hint in challenge 2, then Home and back, counted "first try") ──
// The LRN-2 wire records a checkpoint only when it resolves, so a hint used on a checkpoint the member then left lived
// only in memory. The player keeps the open checkpoints' used hints in this browser's localStorage, per lesson and
// content version, and restores them on a resume (`RESTORE_HINTS`): the checkpoint then resolves as "hint", the stars
// and the completion sentence count it, as the plan's rule says (hints = checkpoints solved after using Hint).
// Best effort: another browser does not see them; storage errors are ignored.

type HintStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const hintKey = (slug: string) => `rc:lesson-hints:${slug}`;

/** The hint plies stored for `slug` at `contentVersion` (another version's are stale: none). */
export function readLessonHints(store: HintStore | null, slug: string, contentVersion: number): number[] {
  try {
    const raw = store?.getItem(hintKey(slug));
    if (!raw) return [];
    const v = JSON.parse(raw) as { v?: unknown; plies?: unknown };
    if (v.v !== contentVersion || !Array.isArray(v.plies)) return [];
    return v.plies.filter((p): p is number => Number.isInteger(p) && p > 0 && p <= 600).slice(0, 20);
  } catch {
    return [];
  }
}

/** Stores the open checkpoints' used hints (an empty list removes the entry). */
export function writeLessonHints(store: HintStore | null, slug: string, contentVersion: number, plies: readonly number[]): void {
  try {
    if (plies.length === 0) store?.removeItem(hintKey(slug));
    else store?.setItem(hintKey(slug), JSON.stringify({ v: contentVersion, plies }));
  } catch {
    // Blocked site data: the hint is kept for this page only.
  }
}

/** This browser's localStorage, or null where reading it throws. */
export function lessonHintStore(): HintStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The cached LRN-1 summary with one lesson's new state (no refetch; plan §5.2 "LRN-2 responses setQueryData"). */
export function mergeProgress(summary: LessonProgressSummary | undefined, legendSlug: string, slug: string, out: LessonProgressOut): LessonProgressSummary | undefined {
  if (!isSummary(summary)) return undefined;
  return {
    legends: summary.legends.map((l) => {
      if (l.legendSlug !== legendSlug) return l;
      const lessons = l.lessons.map((x) => (x.slug === slug ? { ...x, status: out.status, bestStars: out.bestStars } : x));
      return {
        ...l,
        lessons,
        done: lessons.filter((x) => x.status === "completed").length,
        nextSlug: lessons.find((x) => x.status !== "completed")?.slug ?? null,
      };
    }),
  };
}


/** The cache holds LRN-1's answer (a reader that stored something else under the key is left to refetch). */
export function isSummary(v: unknown): v is LessonProgressSummary {
  return !!v && typeof v === "object" && Array.isArray((v as { legends?: unknown }).legends);
}
