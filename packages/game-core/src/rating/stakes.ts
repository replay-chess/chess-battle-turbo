// Stakes (phase-09 plan 8.8): what each result is worth to a player, computed when a rated session starts with the
// same function the finish uses, so the resign confirm's "lose about 8 rating points" equals the result card's delta.
// Casual games have no stakes (the caller sends null).

import { updateAfterGame, type GameRatingConfig, type RatingOpponent, type RatingState } from "./game";
import { GAME } from "./presets";

export interface Stakes {
  win: number;
  draw: number;
  loss: number;
}

/** round(updateAfterGame(me, opp, s).rating) − round(me.rating) for s = 1, ½, 0. */
export function stakesFor(
  me: RatingState,
  opp: RatingOpponent,
  edgeElo: number = 0,
  cfg: GameRatingConfig = GAME,
): Stakes {
  return {
    win: updateAfterGame(me, opp, 1, edgeElo, cfg).delta,
    draw: updateAfterGame(me, opp, 0.5, edgeElo, cfg).delta,
    loss: updateAfterGame(me, opp, 0, edgeElo, cfg).delta,
  };
}

/** Both sides' stakes; `edgeWhite` is the position's edge for White (0 for the standard start). */
export function gameStakes(
  white: RatingState,
  black: RatingState,
  edgeWhite: number = 0,
  cfg: GameRatingConfig = GAME,
): { w: Stakes; b: Stakes } {
  return {
    w: stakesFor(white, black, edgeWhite, cfg),
    b: stakesFor(black, white, edgeWhite === 0 ? 0 : -edgeWhite, cfg),
  };
}
