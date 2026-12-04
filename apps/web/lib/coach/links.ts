// Coach entry-point URLs (phase-07 plan D11, D13, §4.4-§4.7, §5.5-§5.6). Pure and client-safe: every lights-up
// (the review's A key, ⋯ menu, phone top bar and key moments, the complete row, Compare's Ask, the trainer menu and
// the ⌘K Ask mode) builds its link here, so the URL shape lives in one place.
//
//   /review/<ref>/coach?ply=<n>&explain=1&q=<text>&from=<source>    a game thread (D11)
//   /coach?q=<text>&from=<source>                                    the general thread (palette Ask elsewhere)
//
// `from` is analytics only (`coach_opened.source`, lib/analytics/coach-events.ts). The question text travels in `q`,
// which the telemetry redaction (lib/analytics/share-redaction.ts) replaces before any URL leaves the browser.

/** The `?from=` values entry points use (a subset of `COACH_OPEN_SOURCES`; anything else counts as `direct`). */
export type CoachEntrySource = "moment" | "summary" | "complete" | "bank" | "palette" | "phone_topbar" | "shortcut" | "compare";

/** The judgements whose move the coach explains on open (`explain=1`): inaccuracy or worse (§4.5). */
export const EXPLAIN_JUDGEMENTS: readonly string[] = ["inaccuracy", "mistake", "miss", "blunder"];

/** The longest question a `q` carries (the contract's `COACH_QUESTION_MAX_CHARS`; longer text is cut, not refused). */
export const COACH_Q_MAX = 500;

export type CoachGameLink = {
  /** The ply under discussion (the coach board shows the position before it); omitted → the first key moment. */
  ply?: number | null;
  explain?: boolean;
  q?: string | null;
  from?: CoachEntrySource;
};

function trimQ(q: string | null | undefined): string | null {
  const t = (q ?? "").trim();
  return t ? t.slice(0, COACH_Q_MAX) : null;
}

/** `/review/<ref>/coach?…` (D11). A negative ply (the review's start position) asks about the first move. */
export function coachGamePath(ref: string, link: CoachGameLink = {}): string {
  const p = new URLSearchParams();
  if (link.ply !== undefined && link.ply !== null && Number.isFinite(link.ply)) p.set("ply", String(Math.max(0, Math.trunc(link.ply))));
  if (link.explain) p.set("explain", "1");
  const q = trimQ(link.q);
  if (q) p.set("q", q);
  if (link.from) p.set("from", link.from);
  const qs = p.toString();
  return `/review/${encodeURIComponent(ref)}/coach${qs ? `?${qs}` : ""}`;
}

/** `/coach?…` (§4.3): the general thread. */
export function coachGeneralPath(link: { q?: string | null; from?: CoachEntrySource } = {}): string {
  const p = new URLSearchParams();
  const q = trimQ(link.q);
  if (q) p.set("q", q);
  if (link.from) p.set("from", link.from);
  const qs = p.toString();
  return `/coach${qs ? `?${qs}` : ""}`;
}

/**
 * Where the review's "Ask the Coach" (the `A` key, the ⋯ menu, the phone top bar, ⌘K Ask) opens, from the review's
 * `ply` outside a key moment. The review's `ply` is the move on the board (−1 = the start), so its board shows the
 * position AFTER that move; the coach's `ply` is the position BEFORE that ply (its board shows `fens[ply]`). The coach
 * therefore opens at `reviewPly + 1`, the position the review shows (staging m1: at 41…Nxe3 it opened after 41.Kxh3).
 * A move worth explaining (inaccuracy or worse) opens its explain card instead, as "Ask About This Move" does: at the
 * move's own ply, the position it was played from.
 */
export function reviewCoachTarget(reviewPly: number, judgement: string | null | undefined): { ply: number; explain: boolean } {
  if (reviewPly >= 0 && explainWorthy(judgement)) return { ply: reviewPly, explain: true };
  return { ply: Math.max(0, reviewPly + 1), explain: false };
}

/** The review `?ply=` that shows the coach's position (`coachPly` is the position before that ply; −1 = the start). */
export function reviewPlyOf(coachPly: number): number {
  return Math.max(-1, Math.trunc(coachPly) - 1);
}

/** True when the coach should open on the explain card for a move with this judgement (key or null). */
export function explainWorthy(judgement: string | null | undefined): boolean {
  return judgement !== null && judgement !== undefined && EXPLAIN_JUDGEMENTS.includes(judgement);
}

/**
 * The game a page is about, from its pathname: `/review/<ref>` and every page under it (complete, legend, share,
 * coach). Null elsewhere. The palette's Ask goes to that game's thread (§4.4).
 */
export function reviewRefOf(pathname: string | null | undefined): string | null {
  const m = /^\/review\/([^/?#]+)(?:\/|$)/.exec(pathname ?? "");
  if (!m) return null;
  try {
    const ref = decodeURIComponent(m[1]!);
    return ref ? ref : null;
  } catch {
    return null;
  }
}

/** A non-negative integer `?ply=` value, or null. */
export function plyParam(search: string | null | undefined): number | null {
  const raw = new URLSearchParams(search ?? "").get("ply");
  if (raw === null || !/^\d{1,4}$/.test(raw)) return null;
  return Number(raw);
}

// ── The palette's coach target (§4.4: "On /review/[ref]*: …?ply=<current ply>") ────────────────────────────────────
// The review screen publishes the ply on its board while it is mounted, so ⌘K Ask opens the coach at that move even
// when the URL does not say it (the review drops `?ply=` on the last move and uses `?m=` inside a moment). Module
// state, one per tab; a page that leaves clears it.

export type CoachTarget = { gameRef: string; ply: number; explain: boolean };

let target: CoachTarget | null = null;

/** Sets (or, with null, clears) the game and ply the palette's Ask uses. Returns a clear function for effects. */
export function setCoachTarget(next: CoachTarget | null): () => void {
  target = next;
  return () => {
    if (target === next) target = null;
  };
}

export function coachTarget(): CoachTarget | null {
  return target;
}

/**
 * Where the palette's Ask goes from this page: the published target when it is this page's game, else the game in
 * the URL at its `?ply=`, else the general thread.
 */
export function paletteAskPath(input: { pathname: string; search: string; q: string; target?: CoachTarget | null }): string {
  const ref = reviewRefOf(input.pathname);
  if (!ref) return coachGeneralPath({ q: input.q, from: "palette" });
  const t = input.target === undefined ? target : input.target;
  if (t && t.gameRef === ref) return coachGamePath(ref, { ply: t.ply, explain: t.explain, q: input.q, from: "palette" });
  return coachGamePath(ref, { ply: plyParam(input.search), q: input.q, from: "palette" });
}
