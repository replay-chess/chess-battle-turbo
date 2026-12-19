// Tournament limits and lifecycle times (phase-12 plan §7.3 ADM-8b, §8.7, §8.11, §11.3, D12-18). Pure: values that
// come from the environment (`TOURNAMENT_MAX_PLAYERS`) are passed in by the caller, never read here.

import { FIRST_MOVE_MS, STUDY_SECONDS_NON_INITIAL } from "@repo/game-core/constants";
import {
  ratingPoolOf,
  timeClassOf,
  timeLabel,
  wireTimeClass,
  type RatingPool,
  type TimeControlSeconds,
} from "@repo/game-core/rules/timeClass";

/** The name a deleted player's rows show (P10's `DELETED_PLAYER_NAME`, `@repo/contracts/http/account`). */
export const DELETED_PLAYER_NAME = "Deleted player";

// ---- Players cap (D12-18) -------------------------------------------------------------------------------------------

export const MIN_PLAYERS = 2;
/** `TOURNAMENT_MAX_PLAYERS` when unset: 64 until the 256-player k6 run passes on the dev socket box (§9.7). */
export const DEFAULT_MAX_PLAYERS = 64;
/** The contract's `maxParticipants` ceiling and the largest value the env var may raise the cap to. */
export const HARD_MAX_PLAYERS = 256;

/**
 * The effective arena cap from the raw `TOURNAMENT_MAX_PLAYERS` value: an integer clamped to 2…256; unset, empty or
 * not an integer → 64.
 */
export function playerCap(raw: string | number | null | undefined): number {
  const n = typeof raw === "number" ? raw : raw == null || raw.trim() === "" ? Number.NaN : Number(raw.trim());
  if (!Number.isInteger(n)) return DEFAULT_MAX_PLAYERS;
  return Math.min(HARD_MAX_PLAYERS, Math.max(MIN_PLAYERS, n));
}

/** The field message for `maxParticipants` (board copy "Between 2 and {cap}."). */
export function capMessage(cap: number): string {
  return `Between ${MIN_PLAYERS} and ${cap}.`;
}

export type CapError = "not_integer" | "below_min" | "above_cap" | "below_participants";

/** Why `maxParticipants` is refused (ADM-8b create, ADM-8d edit with the current `participantCount`), or null. */
export function maxParticipantsError(n: number, cap: number, participantCount = 0): CapError | null {
  if (!Number.isInteger(n)) return "not_integer";
  if (n < MIN_PLAYERS) return "below_min";
  if (n > cap) return "above_cap";
  if (n < participantCount) return "below_participants";
  return null;
}

// ---- Start window (ADM-8b, ADM-8d, ADM-8f) --------------------------------------------------------------------------

export const START_MIN_LEAD_MS = 10 * 60_000;
export const START_MAX_LEAD_MS = 60 * 24 * 60 * 60_000;

/** The earliest and latest `startsAt` an admin may set at `now`. */
export function startWindow(now: Date): { earliest: Date; latest: Date } {
  return { earliest: new Date(now.getTime() + START_MIN_LEAD_MS), latest: new Date(now.getTime() + START_MAX_LEAD_MS) };
}

/** `startsAt` ≥ now + 10 min and ≤ now + 60 days (both ends inclusive), else the reason. */
export function startsAtError(startsAt: Date, now: Date): "invalid" | "too_soon" | "too_far" | null {
  const t = startsAt.getTime();
  if (!Number.isFinite(t)) return "invalid";
  const w = startWindow(now);
  if (t < w.earliest.getTime()) return "too_soon";
  if (t > w.latest.getTime()) return "too_far";
  return null;
}

// ---- Input limits (§11.3) and the create form's choices (§7.3) -----------------------------------------------------

export const NAME_MAX = 100;
export const DESCRIPTION_MAX = 280;
export const POSITIONS_MAX = 10;
export const DURATION_MINUTES = [30, 60, 90] as const;
export type DurationMinutes = (typeof DURATION_MINUTES)[number];

export const TOURNAMENT_CLOCKS = {
  "3+2": { initialSeconds: 180, incrementSeconds: 2 },
  "5+3": { initialSeconds: 300, incrementSeconds: 3 },
  "10+0": { initialSeconds: 600, incrementSeconds: 0 },
} as const satisfies Record<string, TimeControlSeconds>;
export type TournamentClock = keyof typeof TOURNAMENT_CLOCKS;
export const TOURNAMENT_CLOCK_KEYS = Object.keys(TOURNAMENT_CLOCKS) as TournamentClock[];

// ---- Time class, label and pool (§8.11) ----------------------------------------------------------------------------

export type ClockPool = "bullet" | "blitz" | "rapid" | "classical";

/** The contract's `ClockSpec`: "Blitz 5+3", Lichess bands from game-core (`estimate = initial + 40 × increment`). */
export interface ClockSpecShape {
  initialSeconds: number;
  incrementSeconds: number;
  label: string;
  pool: ClockPool;
}

export function clockSpecOf(tc: TimeControlSeconds): ClockSpecShape {
  const wire = wireTimeClass(timeClassOf(tc));
  if (wire === "untimed") throw new RangeError("a tournament clock is always timed");
  return { initialSeconds: tc.initialSeconds, incrementSeconds: tc.incrementSeconds, label: timeLabel(tc), pool: wire };
}

/** The P9 rating pool a tournament game is rated in (CLASSICAL is rated in RAPID). */
export function ratingPoolFor(tc: TimeControlSeconds): RatingPool {
  const pool = ratingPoolOf(timeClassOf(tc));
  if (!pool) throw new RangeError("a tournament clock is always timed");
  return pool;
}

/** "3+2" for `{180, 2}` when it is one of the three tournament clocks, else null. */
export function tournamentClockKey(tc: TimeControlSeconds): TournamentClock | null {
  for (const k of TOURNAMENT_CLOCK_KEYS) {
    const c = TOURNAMENT_CLOCKS[k];
    if (c.initialSeconds === tc.initialSeconds && c.incrementSeconds === tc.incrementSeconds) return k;
  }
  return null;
}

// ---- Lifecycle times (§8.7) ----------------------------------------------------------------------------------------

/** `lobbyOpensAt = startsAt − 60 min`. */
export const LOBBY_OPENS_BEFORE_MS = 60 * 60_000;
/** `lateJoinUntil = endsAt − 10 min`. */
export const LATE_JOIN_CLOSES_BEFORE_END_MS = 10 * 60_000;
/** Join state `starting_soon` when `startsAt − now` is under 10 min. */
export const STARTING_SOON_MS = 10 * 60_000;
/** The T−5 min reminder (socket toast and P10's future-dated notification row). */
export const REMINDER_BEFORE_MS = 5 * 60_000;
/** `tournament:ending_soon` at `endsAt − 120 s`. */
export const ENDING_SOON_BEFORE_MS = 120_000;
/** Fewer than two players at the start: the start moves by 10 min, at most once, then the arena is cancelled. */
export const START_DELAY_MS = 10 * 60_000;
export const MAX_START_DELAYS = 1;
export const MIN_PLAYERS_TO_START = MIN_PLAYERS;
export const CANCELLED_NOT_ENOUGH_PLAYERS = "not_enough_players";

export function lobbyOpensAtFor(startsAt: Date): Date {
  return new Date(startsAt.getTime() - LOBBY_OPENS_BEFORE_MS);
}

export function endsAtFor(startedAt: Date, durationMinutes: number): Date {
  return new Date(startedAt.getTime() + durationMinutes * 60_000);
}

export function lateJoinUntilFor(endsAt: Date): Date {
  return new Date(endsAt.getTime() - LATE_JOIN_CLOSES_BEFORE_END_MS);
}

/**
 * The longest a tournament game can run, in seconds: study (30) + two first-move windows (2 × 30) + both clocks with
 * 60 moves of increment each (2 × (initial + 60 × inc)) + 60 s slack. 3+2 → 750, 5+3 → 1,110, 10+0 → 1,350.
 */
export function maxGameSec(tc: TimeControlSeconds): number {
  return STUDY_SECONDS_NON_INITIAL + 2 * (FIRST_MOVE_MS / 1000) + 2 * (tc.initialSeconds + 60 * tc.incrementSeconds) + 60;
}

/** The forced finalize (trigger (c)): `endsAt + maxGameSec`; games still running then are not scored. */
export function forcedFinalizeAt(endsAt: Date, tc: TimeControlSeconds): Date {
  return new Date(endsAt.getTime() + maxGameSec(tc) * 1000);
}
