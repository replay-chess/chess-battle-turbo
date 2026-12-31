// The "Coach review" teaser copy of a legend practice result card (phase-08 plan S3 teaser copy, §7.3 PLAY-4). Pure,
// so every case is unit-tested (teaser-copy.test.ts); LegendTeaser renders it.
//
// 2026-12-04 staging pass (minor 4): resigning a legend game before any move read "The coach has graded every move of
// this game." (PLAY-4 answers `graded` when the member has no first move) and "The full review grades the game…",
// although a game under ANALYSIS_MIN_PLIES is never analysed (P3 SKIPPED; plan §4 `over_skipped`: "Too short to
// review"). With no move of the member's, the teaser says so and still reveals the legend's move (the one comparison
// there is: PLAY-4 sends it once the game has ended); a game too short to review says it is too short, never "graded".
import type { LegendCompleteExtra } from "@repo/contracts/http/games";
import { ANALYSIS_MIN_PLIES } from "@repo/contracts/http/plain";

export const SAVED_OFFLINE_TEXT = "Saved offline · the coach will review it when you're back online";
export const NO_MOVE_TEXT = "You didn't play a move this time.";
export const TOO_SHORT_BODY = "Too short to review. Play a few more moves and the coach grades every one of them.";
export const ENDED_EARLY_HEAD = "The game ended before the coach had anything to grade.";

type Reveal = Pick<LegendCompleteExtra, "teaserKey" | "legendMoveSan" | "userFirstSan">;

/** The teaser headline for a reveal (§S3 copy). */
export function teaserHead(extra: Reveal, heroName: string): string {
  switch (extra.teaserKey) {
    case "found":
      return `You found ${extra.legendMoveSan ?? "the move"}, the move ${heroName} played.`;
    case "different":
      return extra.userFirstSan && extra.legendMoveSan
        ? `You played ${extra.userFirstSan}. ${heroName} played ${extra.legendMoveSan} here.`
        : `${heroName} played ${extra.legendMoveSan ?? "a different move"} here.`;
    case "other_side":
      return "You played the other side this time.";
    case "graded":
      return "The coach has graded every move of this game.";
  }
}

/** "The full review grades all 7 of your moves, marks the key moments and shows what to play instead." */
export function teaserBody(memberMoves: number): string {
  const graded = memberMoves === 1 ? "your move" : memberMoves === 0 ? "the game" : `all ${memberMoves} of your moves`;
  return `The full review grades ${graded}, marks the key moments and shows what to play instead.`;
}

/**
 * The headline (null while PLAY-4 has not answered and the device is online: the skeleton shows) and the body.
 * `plies` counts the game's moves from its starting position (the analysis threshold's unit).
 */
export function teaserCopy(i: { reveal: Reveal | null; memberMoves: number; plies: number; heroName: string; online: boolean }): { head: string | null; body: string } {
  const tooShort = i.plies < ANALYSIS_MIN_PLIES;
  const body = tooShort ? TOO_SHORT_BODY : teaserBody(i.memberMoves);
  if (!i.reveal) return { head: i.online ? null : SAVED_OFFLINE_TEXT, body };
  if (i.memberMoves === 0) {
    const legendMove = i.reveal.teaserKey !== "other_side" ? i.reveal.legendMoveSan : null;
    return { head: legendMove ? `You didn't play a move. ${i.heroName} played ${legendMove} here.` : NO_MOVE_TEXT, body };
  }
  if (i.reveal.teaserKey === "graded" && tooShort) return { head: ENDED_EARLY_HEAD, body };
  return { head: teaserHead(i.reveal, i.heroName), body };
}
