// The game-over card's review slots as data (phase-03 plan §4.7, §5.8; P3-D29; boards V3GameOverLegend, V3Game
// `over_analysing` / `over_legend` / the `result.coach` field of the over_* states). Pure, so every state is unit-tested:
//
//   seed     `game:result.review` (live) or the bot `complete` answer → a ReviewStatusDTO in qk.review.status(ref),
//            never regressing a state the cache already has (an A2 answer or a socket event may have arrived first);
//   model    status + game facts → what each slot shows:
//              analysing  disabled primary "Analysing · 64%" with a spinner; the accuracy slot's progress bar
//              done       "Accuracy 91 · 1 moment to learn from", the coach line, primary See What the Coach Thinks
//              failed     "Review paused · retrying" and the primary Open Review (the review shows the failed state)
//              skipped    nothing (too short or aborted)
//              none       a finish that has not reached the cache yet (≤ 60 s after the end, ≥ 6 plies) reads as
//                         analysing 0 %; an older game that was never analysed gets Open Review (A3 enqueues there)
//   legend   the `over_legend` block from LegendSummaryDTO, whatever the analysis state.
// Types only from @repo/contracts: no zod in this chunk (AP-12). Numbers in copy are always computed (P1 rule).
import { ANALYSIS_MIN_PLIES } from "@repo/contracts/http/plain";
import type { LegendSummaryDTO, ReviewStatusDTO } from "@repo/contracts/http/review";
import { queuedLine, runningLine } from "../copy";
import { movesProgress } from "../progress";

export type AnalysisStatus = ReviewStatusDTO["analysis"]["status"];

/** Shorter games are not analysed (the contract's ANALYSIS_MIN_PLIES, from the zod-free module). */
export const GAME_OVER_MIN_PLIES = ANALYSIS_MIN_PLIES;
/** How long after the end a missing status still means "the finish is on its way" (then: never analysed). */
export const GAME_OVER_FRESH_MS = 60_000;

export const GAME_OVER_COPY = {
  coachCta: "See What the Coach Thinks",
  /** The same CTA while the AI coach (`coach` flag) is off: no coach promise (2026-12-03 staging, old N9). */
  reviewCta: "See Your Review",
  openReview: "Open Review",
  analysing: (pct: number) => `Analysing · ${pct}%`,
  paused: "Review paused · retrying",
  pausedTerminal: "Review paused",
  legendLabel: "Legend comparison",
  compareWith: (name: string) => `Compare with ${name}`,
  replayFrom: (move: number) => `Replay from Move ${move}`,
  coachMarker: "C",
  progressLabel: "Analysing your game",
  ready: "Analysis ready",
} as const;

/** The primary link's label: the coach CTA (coach flag on) or the plain review CTA; Open Review otherwise. */
export function primaryLabel(kind: "coach" | "open", coachOn: boolean): string {
  if (kind !== "coach") return GAME_OVER_COPY.openReview;
  return coachOn ? GAME_OVER_COPY.coachCta : GAME_OVER_COPY.reviewCta;
}

// ── seeding ─────────────────────────────────────────────────────────────────────────────────────────────────────
export type ReviewSeed = {
  status: AnalysisStatus;
  etaSec?: number | null;
  /** The bot complete's legend block (undefined = unknown, keep what the cache has). */
  comparison?: LegendSummaryDTO | null;
};

/**
 * The status DTO a seed stands for, or null to keep `prev`: a cache that already holds a real state (anything but
 * `none`) is newer than a seed, except that a seed's legend block fills a missing one.
 */
export function statusFromSeed(prev: ReviewStatusDTO | undefined, seed: ReviewSeed, totalPlies: number): ReviewStatusDTO | null {
  if (prev && prev.analysis.status !== "none") {
    if (seed.comparison && !prev.comparison) return { ...prev, comparison: seed.comparison };
    return null;
  }
  if (seed.status === "none" && prev) return seed.comparison && !prev.comparison ? { ...prev, comparison: seed.comparison } : null;
  const live = seed.status === "queued" || seed.status === "running";
  return {
    v: 1,
    analysis: {
      status: seed.status,
      gradedPlies: 0,
      totalPlies: Math.max(0, totalPlies, prev?.analysis.totalPlies ?? 0),
      failedAtPly: null,
      retryable: false,
      retryAt: null,
      code: null,
      etaSec: live ? (seed.etaSec ?? null) : null,
    },
    review: { ready: false, accuracy: null, momentsCount: 0, isClean: false, coachLine: null },
    comparison: seed.comparison !== undefined ? seed.comparison : (prev?.comparison ?? null),
    bank: null,
  };
}

/**
 * The plies played in a game: its end's absolute ply less the ply it started from. fix-r3 (staging 2026-12-04 minor 3):
 * the card compared the ABSOLUTE ply with ANALYSIS_MIN_PLIES, so a legend game started at move 10 and resigned at once
 * (ply 19) read as long enough: "Waiting for the engine · Analysing 0%" with a spinner for 10–20 s until A2 said
 * `skipped`. The server counts the moves played (P3 SKIPPED under 6), and so does this.
 */
export function playedPlies(resultPly: number, startPly: number): number {
  return Math.max(0, resultPly - Math.max(0, startPly));
}

// ── the view model ──────────────────────────────────────────────────────────────────────────────────────────────
export type GameOverInput = {
  /** qk.review.status(ref); undefined before the first A2 answer or seed. */
  status: ReviewStatusDTO | undefined;
  /** Plies played in this game (ResultView.ply). */
  plies: number;
  /** The game ended less than GAME_OVER_FRESH_MS ago (its finish may still be on the way). */
  fresh: boolean;
};

export type AccuracySlot =
  | { kind: "analysing"; label: string; pct: number }
  | { kind: "done"; label: string }
  | { kind: "paused"; label: string };

export type PrimarySlot =
  | { kind: "analysing"; pct: number }
  | { kind: "coach" }
  | { kind: "open" };

export interface GameOverModel {
  /** The status the click telemetry reports (`none` while nothing is known). */
  status: AnalysisStatus;
  primary: PrimarySlot | null;
  accuracy: AccuracySlot | null;
  coachLine: string | null;
  legend: LegendSummaryDTO | null;
}

/** Whole percent of graded plies, never 100 before `done` (the primary flips then). */
export function gradedPct(graded: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(99, Math.floor((graded * 100) / total)));
}

/** "Accuracy 91 · 1 moment to learn from"; "Accuracy 97 · Clean game"; without an accuracy, the moments alone. */
export function accuracyHeadline(accuracy: number | null, moments: number, isClean: boolean): string {
  const tail = isClean || moments === 0 ? "Clean game" : `${moments} ${moments === 1 ? "moment" : "moments"} to learn from`;
  return accuracy === null ? tail : `Accuracy ${accuracy} · ${tail}`;
}

export function gameOverModel(input: GameOverInput): GameOverModel {
  const s = input.status;
  const long = input.plies >= GAME_OVER_MIN_PLIES;
  const legend = s?.comparison ?? null;
  const status: AnalysisStatus = s?.analysis.status ?? "none";
  const analysing = (pct: number, line: string): Pick<GameOverModel, "primary" | "accuracy"> => ({
    primary: { kind: "analysing", pct },
    accuracy: { kind: "analysing", label: line, pct },
  });

  switch (status) {
    case "queued": {
      const a = s!.analysis;
      return { status, ...analysing(0, queuedLine(a.etaSec)), coachLine: null, legend };
    }
    case "running": {
      const a = s!.analysis;
      const pct = gradedPct(a.gradedPlies, a.totalPlies);
      // The line counts moves, not plies (plan §4.1 "Copy notes"), as the review screen does.
      const { movesDone, movesTotal } = movesProgress(a.gradedPlies, a.totalPlies);
      return { status, ...analysing(pct, runningLine(movesDone, movesTotal)), coachLine: null, legend };
    }
    case "done": {
      const r = s!.review;
      return {
        status,
        primary: { kind: "coach" },
        accuracy: { kind: "done", label: accuracyHeadline(r.accuracy, r.momentsCount, r.isClean) },
        coachLine: r.coachLine ? r.coachLine.slice(0, 160) : null,
        legend,
      };
    }
    case "failed": {
      const retryable = s!.analysis.retryable;
      return {
        status,
        primary: { kind: "open" },
        accuracy: { kind: "paused", label: retryable ? GAME_OVER_COPY.paused : GAME_OVER_COPY.pausedTerminal },
        coachLine: null,
        legend,
      };
    }
    case "skipped":
      return { status, primary: null, accuracy: null, coachLine: null, legend };
    case "none":
      if (!long) return { status, primary: null, accuracy: null, coachLine: null, legend };
      if (input.fresh) return { status, ...analysing(0, queuedLine(null)), coachLine: null, legend };
      return { status, primary: { kind: "open" }, accuracy: null, coachLine: null, legend };
  }
}

// ── the "already ended" zone's review link ──────────────────────────────────────────────────────────────────────
/**
 * What the `already_ended` zone (a finished game reopened at /game/<ref>) offers, by the review that exists (fix-r3,
 * staging 2026-12-04 minor 6: an analysed game said "This game has already ended" with "Analyse Game"):
 *   analysed   the review CTA ("See What the Coach Thinks", "See Your Review" with the coach off)
 *   analysing  "Open Review · analysing 64%" (the review page follows the progress)
 *   too_short  no link: "Too short to review." (decided from the plies played at once; or A2 says `skipped`)
 *   open       "Open Review": never analysed, failed, or not known yet (the review page enqueues or explains)
 */
export type EndedReviewLink =
  | { kind: "analysed"; label: string }
  | { kind: "analysing"; label: string; pct: number }
  | { kind: "open"; label: string }
  | { kind: "too_short"; label: string };

export const ENDED_REVIEW_COPY = {
  tooShort: "Too short to review.",
  analysing: (pct: number) => `Open Review · analysing ${pct}%`,
} as const;

export function endedReviewLink(status: ReviewStatusDTO | undefined, plies: number, coachOn: boolean): EndedReviewLink {
  const s = status?.analysis.status ?? "none";
  if (plies < GAME_OVER_MIN_PLIES || s === "skipped") return { kind: "too_short", label: ENDED_REVIEW_COPY.tooShort };
  if (s === "done") return { kind: "analysed", label: primaryLabel("coach", coachOn) };
  if (s === "queued") return { kind: "analysing", label: ENDED_REVIEW_COPY.analysing(0), pct: 0 };
  if (s === "running") {
    const pct = gradedPct(status!.analysis.gradedPlies, status!.analysis.totalPlies);
    return { kind: "analysing", label: ENDED_REVIEW_COPY.analysing(pct), pct };
  }
  return { kind: "open", label: GAME_OVER_COPY.openReview };
}

// ── the legend block (`over_legend`) ────────────────────────────────────────────────────────────────────────────
export type LegendLine =
  | { kind: "followed"; text: string }
  | { kind: "diverged"; lead: string; matched: string | null; middle: string; yours: string; between: string; theirs: string; end: string };

/** The fullmove number of a move label ("12." → 12, "25…" → 25). */
export function moveNumberOf(label: string): number {
  const n = Number.parseInt(label, 10);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

/**
 * The block's sentence, in parts so the matched count and the moves can be styled (the board bolds the count and sets
 * the moves in mono, the legend's in the legend colour). Gender-neutral: the board's "his path" becomes the name.
 *   user left:      You matched Morphy for **2 of 3** moves, then left Morphy’s path with 12.Ba4 (Morphy played 12.O-O-O).
 *   opponent left:  You matched Kasparov for **6 of 6** moves before the game left Kasparov’s path on 25…Kb6 (the
 *                   original game went 25…Kxd4).
 *   followed:       You followed Morphy to the end.
 *   opponent left before the member's first move (a game started from a legend position whose opponent moved first
 *   and left the line at once: nothing was compared, so no count; regression staging-legend-0-of-0):
 *                   The game left Kieseritzky’s path on 18.Nb6 before your first move (the original game went 18.Bxd7).
 */
export function legendLine(c: LegendSummaryDTO): LegendLine {
  const name = c.legendName;
  const d = c.divergence;
  if (!d) return { kind: "followed", text: `You followed ${name} to the end.` };
  const yours = `${d.moveLabel}${d.userSan}`;
  const theirs = `${d.moveLabel}${d.legendSan}`;
  const matched = `${c.matched} of ${c.compared}`;
  if (d.by === "opponent" && c.compared === 0) {
    return {
      kind: "diverged",
      lead: `The game left ${name}’s path on `,
      matched: null,
      middle: "",
      yours,
      between: " before your first move (the original game went ",
      theirs,
      end: ").",
    };
  }
  if (d.by === "opponent") {
    return {
      kind: "diverged",
      lead: `You matched ${name} for `,
      matched,
      middle: ` moves before the game left ${name}’s path on `,
      yours,
      between: " (the original game went ",
      theirs,
      end: ").",
    };
  }
  return {
    kind: "diverged",
    lead: `You matched ${name} for `,
    matched,
    middle: ` moves, then left ${name}’s path with `,
    yours,
    between: ` (${name} played `,
    theirs,
    end: ").",
  };
}

/** The Replay link (only when the member left the path; `replayHref` is null otherwise). */
export function replayLink(c: LegendSummaryDTO): { href: string; label: string; ply: number } | null {
  if (!c.replayHref || !c.divergence) return null;
  return { href: c.replayHref, label: GAME_OVER_COPY.replayFrom(moveNumberOf(c.divergence.moveLabel)), ply: c.divergence.ply };
}

/**
 * P7: the status's coach line passed the LLM verifier. A2 carries it as `review.coachLineVerified` (optional on the wire;
 * the socket-built status of `analysis:done` leaves it out, so it reads false until A2 is read again on
 * `review:text_ready`); absent → false, so template text never gets the tag.
 */
export function coachLineVerified(status: ReviewStatusDTO | undefined): boolean {
  const review = status?.review;
  return review?.ready === true && review.coachLine !== null && review.coachLineVerified === true;
}

/**
 * The card waits for the coach's text (D25 a): the analysis is done and the line on screen is still the template. The
 * listener then also runs the plan's two delayed A2 reads (+8 s, +20 s), so a `review:text_ready` frame missed while the
 * socket reconnected (or emitted before the listener existed) still swaps the line in. A2 carries no `textJobQueued`,
 * so an unverified line is the only signal; when the text fell back to the template the two reads change nothing.
 */
export function coachTextPending(status: ReviewStatusDTO | undefined): boolean {
  return status?.analysis.status === "done" && status.review.coachLine !== null && !coachLineVerified(status);
}
