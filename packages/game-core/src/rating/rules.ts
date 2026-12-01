// Which games are rated (phase-09 plan 8.5). Rules 1–5 are decided when the game is created and stored in
// `games.rated` / `game_players.rated`; rule 6 (an aborted game is never rated) is structural: aborts, first-move
// timeouts and no-shows go through P2's abort path, which never touches ratings.

import { ratingPoolOf, type RatingPool, type TimeClass } from "../rules/timeClass";
import type { WireTimeClass } from "../machine/types";

export type RatedMode = "ONLINE" | "FRIEND" | "TOURNAMENT" | "BOT" | "LEGEND_BOT" | "IMPORTED";

/** How the game starts: the standard position, a `LEGEND_POOL` position (with its balance), a share, anything else. */
export type RatedStart =
  | { kind: "standard" }
  | { kind: "legend"; balanceCp: number | null }
  | { kind: "shared" }
  | { kind: "position" };

/** Legend positions are rated only when |balanceCp| ≤ this (owner decision D6). */
export const MAX_RATED_BALANCE_CP = 150;
/** A pair's 4th and later finished rated game within 24 h is casual (D9). */
export const PAIR_RATED_CAP = 3;
export const PAIR_WINDOW_MS = 24 * 60 * 60 * 1000;

export type UnratedReason = "mode" | "players" | "start" | "pool" | "pair_cap";

/** Rule 1: ONLINE, FRIEND when the challenge asked for a rated game, TOURNAMENT. Bots and imports never. */
export function modeIsRated(mode: RatedMode, challengeRated = false): boolean {
  return mode === "ONLINE" || mode === "TOURNAMENT" || (mode === "FRIEND" && challengeRated);
}

/** Rule 3: the standard start, or a balanced legend position. Shares and other positions are casual. */
export function startIsRated(start: RatedStart): boolean {
  if (start.kind === "standard") return true;
  if (start.kind === "legend") return start.balanceCp !== null && Math.abs(start.balanceCp) <= MAX_RATED_BALANCE_CP;
  return false;
}

/** Rule 4: the rating pool (BULLET, BLITZ, RAPID; CLASSICAL is rated in RAPID), or null when never rated. */
export function ratedPoolOf(tc: TimeClass | WireTimeClass): RatingPool | null {
  return ratingPoolOf(tc);
}

/**
 * Rules 1, 3, 4: can a game with this mode, start and clock be rated at all (before knowing the opponent)? A
 * challenge's `rated` is `body.rated && ratedEligible(…)`.
 */
export function ratedEligible(input: {
  mode: RatedMode;
  challengeRated?: boolean;
  start: RatedStart;
  timeClass: TimeClass | WireTimeClass;
}): boolean {
  return (
    modeIsRated(input.mode, input.challengeRated ?? false) &&
    startIsRated(input.start) &&
    ratedPoolOf(input.timeClass) !== null
  );
}

export interface RatedGameInput {
  mode: RatedMode;
  challengeRated?: boolean;
  start: RatedStart;
  timeClass: TimeClass | WireTimeClass;
  /** Rule 2: both players' user ids, and whether both are human members. */
  whiteUserId: string | number | bigint | null;
  blackUserId: string | number | bigint | null;
  bothHumanMembers: boolean;
  /** Rule 5: the pair's finished, rated, non-aborted games in the last 24 h (`countPairRatedGames`). */
  pairRatedGames24h: number;
}

/** Rules 1–5, with the first rule that fails. */
export function ratedDecision(input: RatedGameInput): { rated: boolean; reason: UnratedReason | null } {
  if (!modeIsRated(input.mode, input.challengeRated ?? false)) return { rated: false, reason: "mode" };
  const { whiteUserId: w, blackUserId: b } = input;
  if (!input.bothHumanMembers || w === null || b === null || String(w) === String(b)) {
    return { rated: false, reason: "players" };
  }
  if (!startIsRated(input.start)) return { rated: false, reason: "start" };
  if (ratedPoolOf(input.timeClass) === null) return { rated: false, reason: "pool" };
  if (input.pairRatedGames24h >= PAIR_RATED_CAP) return { rated: false, reason: "pair_cap" };
  return { rated: true, reason: null };
}

export function isRatedGame(input: RatedGameInput): boolean {
  return ratedDecision(input).rated;
}

/** One of the pair's earlier games, as `game_players` stores it for one of the two players against the other. */
export interface PairGameRow {
  rated: boolean;
  /** `game_players.result`: WIN | LOSS | DRAW for a finished game; anything else (aborted, null) does not count. */
  result: string | null;
  /** Epoch ms; null while the game is live. */
  endedAt: number | null;
}

/**
 * Rule 5's count, the same filter as the creation statement's `cap` CTE (`rated AND result IN ('WIN','LOSS','DRAW')
 * AND "endedAt" > now − 24 h`): aborted games and no-shows never use up a pair's rated games.
 */
export function countPairRatedGames(rows: readonly PairGameRow[], now: number): number {
  let n = 0;
  for (const row of rows) {
    if (!row.rated || row.endedAt === null) continue;
    if (row.result !== "WIN" && row.result !== "LOSS" && row.result !== "DRAW") continue;
    if (row.endedAt > now - PAIR_WINDOW_MS) n++;
  }
  return n;
}
