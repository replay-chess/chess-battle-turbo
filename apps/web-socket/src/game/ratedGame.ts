// A rated live game's rating context (phase-09 plan 8.5, 8.6, 8.8): both players' pre-game pool ratings, inflated once
// for inactivity at the game's start, the position handicap, and from them the stakes (at the start) and the finish
// values (at the end), with the same function (`updateAfterGame`, GAME preset), so the resign confirm's "lose about 8
// rating points" equals the result card's delta. Pure: no I/O.
//
// Where the pre-game values come from: the session load's lateral (loadLiveGame: both players' player_ratings rows of
// the pool, exact), else the socket's rating cache (a queue game built from the matchmaker's entries: the identity
// read's rows or the token's `r` claim), else Glickman's defaults. A side without a row gets its seed anchors from the
// pre-game value (the pool's first row; the finish never overwrites anchors of an existing row).
import type { RatingPair } from "@repo/contracts/socket/events";
import type { FinishRatings, FinishRatingSide } from "@repo/db/live";
import {
  edgeEloForWhite,
  gameStakes,
  inflateForIdle,
  updateBothAfterGame,
  type GameScore,
  type RatingState,
  type RatingUpdate,
} from "@repo/game-core/rating";
import type { GameStakes } from "@repo/game-core";
import type { LegendPoolEntry } from "@repo/game-core/matchmaking/types";
import { LEGEND_POOL } from "@repo/game-core/matchmaking/legend-pool";
import type { PoolRating, RatedPool } from "./ratingCache";

type Side = "w" | "b";

export interface RatedSide {
  userId: bigint;
  userRef: string;
  /** The value the game starts from (inflated for idle time; what stakes and the finish use). */
  pre: RatingState;
  /** The stored peak's date (epoch ms), kept unless the peak rises. */
  peakAt: number | null;
  /** The pool's start, written only when this game creates the pool's first row. */
  seed: { from: "chesscom" | "lichess" | "self" | null; rating: number; rd: number };
  /** The value was a stored row (exact). */
  exact: boolean;
  /** A stored row existed when the value was learnt (false: defaults or a seed-rule token value). Default true. */
  fromRow?: boolean;
}

export interface SessionRating {
  pool: RatedPool;
  /** Epoch ms the pre-game values were inflated to (the game's start). */
  startAt: number;
  /** The position's rating edge for White (0 for the standard start, plan 8.6 "Position handicap"). */
  edgeWhite: number;
  w: RatedSide;
  b: RatedSide;
}

const SEEDED_FROM = new Set(["chesscom", "lichess", "self"]);

/** The rating edge for White of a start FEN: a legend pool position's `balanceCp` (default LEGEND_POOL), else 0. */
export function edgeWhiteOf(startFen: string, pool: readonly LegendPoolEntry[] = LEGEND_POOL): number {
  const entry = pool.find((p) => p.fen === startFen);
  return entry ? edgeEloForWhite(entry.balanceCp) : 0;
}

/** One side's pre-game state from a pool rating, inflated for idle time up to `startAt` (seed rows never are). */
export function ratedSideOf(userId: bigint, userRef: string, value: PoolRating, startAt: number): RatedSide {
  const base: RatingState = { rating: value.rating, rd: value.rd, vol: value.vol, games: value.games, peak: value.peak };
  const pre = value.updatedAt !== null ? inflateForIdle(base, value.updatedAt, startAt) : base;
  const from = value.seededFrom !== null && SEEDED_FROM.has(value.seededFrom) ? (value.seededFrom as RatedSide["seed"]["from"]) : null;
  return {
    userId,
    userRef,
    pre,
    peakAt: value.peakAt,
    seed: value.row
      ? { from, rating: value.seedRating ?? value.rating, rd: value.seedRd ?? value.rd }
      : { from: null, rating: value.rating, rd: value.rd },
    exact: value.exact,
    fromRow: value.row,
  };
}

export function sessionRatingOf(input: {
  pool: RatedPool;
  startFen: string;
  startAt: number;
  w: RatedSide;
  b: RatedSide;
  /** The process's legend pool (default LEGEND_POOL; the socket server's `legendPool` option). */
  legendPool?: readonly LegendPoolEntry[];
}): SessionRating {
  return { pool: input.pool, startAt: input.startAt, edgeWhite: edgeWhiteOf(input.startFen, input.legendPool), w: input.w, b: input.b };
}

/** Each side's stakes (plan 8.8). */
export function stakesOf(sr: SessionRating): { w: GameStakes; b: GameStakes } {
  return gameStakes(sr.w.pre, sr.b.pre, sr.edgeWhite);
}

export function scoreOf(winner: Side | null): GameScore {
  return winner === "w" ? 1 : winner === "b" ? 0 : 0.5;
}

export interface FinishPlan {
  input: FinishRatings;
  updates: { w: RatingUpdate; b: RatingUpdate };
}

function finishSide(side: RatedSide, u: RatingUpdate, endedAt: Date): FinishRatingSide {
  return {
    userId: side.userId,
    rating: u.rating,
    rd: u.rd,
    volatility: u.vol,
    games: u.games,
    peak: u.peak,
    peakAt: u.peakChanged ? endedAt : side.peakAt !== null ? new Date(side.peakAt) : endedAt,
    seededFrom: side.seed.from,
    seedRating: side.seed.rating,
    seedRd: side.seed.rd,
    ratingAfter: u.after,
    ratingDelta: u.delta,
    fromRow: side.fromRow ?? true,
  };
}

/** The finish fragment's input (plan 8.6): both players updated from the other's pre-game values. */
export function finishPlanOf(sr: SessionRating, winner: Side | null, endedAt: Date): FinishPlan {
  const updates = updateBothAfterGame(sr.w.pre, sr.b.pre, scoreOf(winner), sr.edgeWhite);
  return {
    input: { pool: sr.pool, w: finishSide(sr.w, updates.w, endedAt), b: finishSide(sr.b, updates.b, endedAt) },
    updates,
  };
}

const WIRE_POOL: Record<RatedPool, "bullet" | "blitz" | "rapid"> = { BULLET: "bullet", BLITZ: "blitz", RAPID: "rapid" };

/** `game:result.ratings` (plan 7.3). */
export function ratingPairOf(pool: RatedPool, updates: { w: RatingUpdate; b: RatingUpdate }): RatingPair {
  const change = (u: RatingUpdate) => ({ pool: WIRE_POOL[pool], before: u.before, after: u.after, delta: u.delta, provisional: u.provisional });
  return { w: change(updates.w), b: change(updates.b) };
}

/** The cache value a finished side now holds (exact: it is what the finish wrote). */
export function cachedAfter(side: RatedSide, u: RatingUpdate, endedAt: number): PoolRating {
  return {
    rating: u.rating,
    rd: u.rd,
    vol: u.vol,
    games: u.games,
    peak: u.peak,
    peakAt: u.peakChanged ? endedAt : side.peakAt,
    updatedAt: endedAt,
    exact: true,
    row: true,
    seededFrom: side.seed.from,
    seedRating: side.seed.rating,
    seedRd: side.seed.rd,
  };
}

/** The person property `rating_band_<pool>` (fix-r28): the 200-wide band of a rating (1184 → 1000), clamped to 0…4000. */
export function ratingBandOf(rating: number): number {
  return Math.min(4_000, Math.max(0, Math.floor(rating / 200) * 200));
}

/** `rating_changed.before_bucket`: the 100-wide bucket of a rating (1184 → 1100), clamped to 0…4000. */
export function ratingBucketOf(rating: number): number {
  return Math.min(4_000, Math.max(0, Math.floor(rating / 100) * 100));
}
