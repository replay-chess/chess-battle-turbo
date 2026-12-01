// One rated game for one player (phase-09 plan 8.6): P5's `glicko2()` with the `GAME` preset, one game per rating
// period, the position handicap applied by shifting the opponent's rating, the rating clamp, the game count and the
// peak. Both players are updated from the other's pre-game values. Pure and deterministic: the same inputs give the
// same bits, so the socket's stakes (at the start) and its finish (at the end) agree exactly.
//
// Inactivity is not applied here: the caller passes both states through `inflateForIdle()` once, with the game's
// start time, and uses those values for the stakes and for the finish.

import { glicko2, GLICKO_SCALE, type GlickoConfig, type GlickoResult, type GlickoState } from "./glicko2";
import { shiftOpponent } from "./handicap";
import { GAME, type GameRatingExtras } from "./presets";

export type GameRatingConfig = GlickoConfig & GameRatingExtras;

/** Glickman's defaults for someone with no rating (phase-09 plan 8.6): r 1500, RD 350, σ 0.06. */
export const DEFAULT_GAME_RATING = Object.freeze({ rating: 1500, rd: 350, vol: 0.06, games: 0 });

/** A pool rating as `player_ratings` stores it (`peak` null until the first rated game). */
export interface RatingState {
  rating: number;
  rd: number;
  vol: number;
  /** Rated games played in the pool (0 for a seed row). */
  games: number;
  peak?: number | null;
}

/** The opponent's pre-game rating and RD in the same pool. */
export interface RatingOpponent {
  rating: number;
  rd: number;
}

export type GameScore = 0 | 0.5 | 1;

/** Games below this count are provisional ("1184?"). */
export const PROVISIONAL_GAMES = 5;

export function isProvisional(games: number): boolean {
  return games < PROVISIONAL_GAMES;
}

export interface RatingUpdate {
  /** The new stored values. */
  rating: number;
  rd: number;
  vol: number;
  games: number;
  /** max(previous peak, round(new rating)). */
  peak: number;
  /** The peak moved (the caller sets `peakAt`). */
  peakChanged: boolean;
  /** Display values: rounded before and after, and their difference (what the result card and stakes show). */
  before: number;
  after: number;
  delta: number;
  /** Still provisional after this game. */
  provisional: boolean;
}

/**
 * The player's rating after one rated game. `edgeElo` is the position's edge for the player (`handicap.ts`
 * `edgeEloFor`; 0 for the standard start). The new rating is clamped to `cfg.clamp`; RD and σ are bounded by
 * `glicko2()` with the same config.
 */
export function updateAfterGame(
  player: RatingState,
  opp: RatingOpponent,
  score: GameScore,
  edgeElo: number = 0,
  cfg: GameRatingConfig = GAME,
): RatingUpdate {
  const next = glicko2(
    { r: player.rating, rd: player.rd, vol: player.vol },
    [shiftOpponent({ r: opp.rating, rd: opp.rd, s: score }, edgeElo)],
    cfg,
  );
  const [lo, hi] = cfg.clamp;
  const rating = Math.min(hi, Math.max(lo, next.r));
  const after = Math.round(rating);
  const before = Math.round(player.rating);
  const prevPeak = player.peak ?? null;
  const peak = prevPeak === null ? after : Math.max(prevPeak, after);
  const games = player.games + 1;
  return {
    rating,
    rd: next.rd,
    vol: next.vol,
    games,
    peak,
    peakChanged: prevPeak === null || after > prevPeak,
    before,
    after,
    delta: after - before,
    provisional: isProvisional(games),
  };
}

/** Both sides of one rated game, each from the other's pre-game values. `edgeWhite`: the position's edge for White. */
export function updateBothAfterGame(
  white: RatingState,
  black: RatingState,
  whiteScore: GameScore,
  edgeWhite: number = 0,
  cfg: GameRatingConfig = GAME,
): { w: RatingUpdate; b: RatingUpdate } {
  const blackScore = (1 - whiteScore) as GameScore;
  return {
    w: updateAfterGame(white, black, whiteScore, edgeWhite, cfg),
    b: updateAfterGame(black, white, blackScore, edgeWhite === 0 ? 0 : -edgeWhite, cfg),
  };
}

/**
 * Steps 3–4 of Glickman's paper for one period: the estimated variance v and the improvement Δ (Glicko-2 scale).
 * Diagnostics and tests only (the update itself is P5's `glicko2()`).
 */
export function periodTerms(state: GlickoState, results: readonly GlickoResult[]): { v: number; delta: number } {
  const mu = (state.r - 1500) / GLICKO_SCALE;
  let vInv = 0;
  let sum = 0;
  for (const res of results) {
    const muJ = (res.r - 1500) / GLICKO_SCALE;
    const phiJ = res.rd / GLICKO_SCALE;
    const g = 1 / Math.sqrt(1 + (3 * phiJ * phiJ) / (Math.PI * Math.PI));
    const e = 1 / (1 + Math.exp(-g * (mu - muJ)));
    vInv += g * g * e * (1 - e);
    sum += g * (res.s - e);
  }
  const v = 1 / vInv;
  return { v, delta: v * sum };
}
