// Matchmaking types (phase-09 plan 8.2–8.4). The socket's Matchmaker (WS/src/queue) keeps the entries in memory; the
// pure rules here decide who pairs with whom and in which bucket.

import type { TcPreset } from "../rules/timeClass";

export type Side = "w" | "b";
/** The colour a player asked for. */
export type ColorPref = "w" | "b" | "random";
/** A bucket group: the rating pool of the preset, lower case (CLASSICAL-stored 30+0 is `rapid`). */
export type QueueGroup = "bullet" | "blitz" | "rapid";
/** The start the player asked for. */
export type QueueStart = "start" | "legend";

/** What the pairing tick reads of an entry. The socket's entry (plan 8.2.3) carries more (socket id, name, …). */
export interface PairingEntry {
  userRef: string;
  /** The pool rating (effective: row or seed rule). */
  rating: number;
  preset: TcPreset;
  color: ColorPref;
  /** Epoch ms. */
  joinedAt: number;
  widenedSent: boolean;
  /** fix-r25: the widening step last notified (`widenStepFor`); absent counts as 1 when `widenedSent`, else 0. */
  widenStep?: number;
  /** fix-r5 F14: `held` was sent for this search (optional: entries built before it count as not sent). */
  heldSent?: boolean;
  connected: boolean;
  /** A creation for this entry is in flight: no other tick may take it. */
  pairing: boolean;
}

/** The socket's entry (plan 8.2.3). */
export interface QueueEntry extends PairingEntry {
  socketId: string;
  name: string;
  initials: string;
  avatarUrl: string | null;
  rd: number;
  games: number;
  provisional: boolean;
  group: QueueGroup;
  disconnectedAt: number | null;
  failures: number;
}

export interface RatingRange {
  min: number;
  max: number;
  plusMinus: number;
  /**
   * fix-r25: set (only) once the range is unlimited. `min`, `max` and `plusMinus` then keep the last limited step, so
   * a reader that does not know the key still shows a valid window.
   */
  any?: true;
}

/** What one tick asks the socket to do. Pure: the tick never mutates the entries. */
export type TickEffect<E extends PairingEntry = PairingEntry> =
  | { kind: "timeout"; e: E; searchedMs: number }
  /** Once per widening step (fix-r25). `range` is the ± value (the last limited one when `any`). */
  | { kind: "widened"; e: E; range: number; step: number; any: boolean; merged: boolean }
  /** fix-r5 F14: `e`'s only compatible opponent is held back as a recent opponent until `until` (once per search). */
  | { kind: "held"; e: E; until: number }
  | { kind: "pair"; a: E; b: E; preset: TcPreset; merged: boolean };

export interface TickDeps<E extends PairingEntry = PairingEntry> {
  /** Ms since `a` and `b` last finished a game together, or null. */
  recentlyPlayed(a: E, b: E): number | null;
  /** P10 blocks; false until then. */
  isBlocked(a: E, b: E): boolean;
}

/** In-memory colour balance (the socket's `colorHistory.ts`): whites − blacks over the last 10 rated games. */
export interface ColorHistory {
  balance(userRef: string): number;
}

/** One entry of the generated `LEGEND_POOL` (plan 8.3; the file is built by `WEB/scripts/build-legend-pool.ts`). */
export interface LegendPoolEntry {
  slug: string;
  fen: string;
  name: string;
  event: string | null;
  year: number | null;
  sideToMove: Side;
  afterLabel: string | null;
  startPly: number;
  header: string;
  /** The SAN moves before `fen` ("Game starts here"), at most 120, as `games.meta.prefixSan`. */
  prefixSan: readonly string[];
  prefixStartMoveNo: number;
  legendSide: Side | null;
  /** Stockfish's evaluation from White's side, |balanceCp| ≤ 150. */
  balanceCp: number;
}
