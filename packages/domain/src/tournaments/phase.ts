// Derived display phase and join state (phase-12 plan §8.4): no new enum in the database; the same functions run on
// the server (with P1's `ctx.now`, so `x-rc-now` drives them in tests), the socket and the client (on `useNow`).
// The string unions equal the contract's zod enums (`CT/http/tournaments.ts` TournamentPhase, AdminPhase,
// `joinState`, the list `tab`); P12-C2 holds the compile-time equality check. Pure: no Prisma, no env, no I/O.

import { LATE_JOIN_CLOSES_BEFORE_END_MS, LOBBY_OPENS_BEFORE_MS, STARTING_SOON_MS } from "./limits";

/** The stored `TournamentStatus` enum. */
export type TournamentStatus = "LOBBY" | "ACTIVE" | "COMPLETED" | "CANCELLED";

export const TOURNAMENT_PHASES = ["upcoming", "lobby", "live", "finishing", "finished", "cancelled"] as const;
export type TournamentPhase = (typeof TOURNAMENT_PHASES)[number];

export const ADMIN_PHASES = ["scheduled", "lobby", "live", "completed", "cancelled"] as const;
export type AdminPhase = (typeof ADMIN_PHASES)[number];

export const JOIN_STATES = ["open", "starting_soon", "late_entry", "closed", "full", "cancelled"] as const;
export type JoinState = (typeof JOIN_STATES)[number];

export const LIST_TABS = ["live", "upcoming", "finished"] as const;
export type ListTab = (typeof LIST_TABS)[number];

/** A point in time as the server (Date), the socket (epoch ms) or the client (ISO string from a DTO) holds it. */
export type Instant = Date | number | string;

/** Epoch ms of an `Instant`; throws on an unparsable value. */
export function toMs(t: Instant): number {
  const v = t instanceof Date ? t.getTime() : typeof t === "number" ? t : Date.parse(t);
  if (!Number.isFinite(v)) throw new RangeError(`not a time: ${String(t)}`);
  return v;
}

const ms = toMs;

export interface PhaseInput {
  status: TournamentStatus;
  /** NULL only on legacy rows before backfill B7; then `startsAt − 60 min` is used. */
  lobbyOpensAt: Instant | null;
  endsAt: Instant | null;
  startsAt?: Instant | null;
}

export function derivePhase(t: PhaseInput, now: Instant): TournamentPhase {
  if (t.status === "CANCELLED") return "cancelled";
  if (t.status === "COMPLETED") return "finished";
  const n = ms(now);
  if (t.status === "ACTIVE") return t.endsAt != null && n >= ms(t.endsAt) ? "finishing" : "live";
  const opens =
    t.lobbyOpensAt != null ? ms(t.lobbyOpensAt) : t.startsAt != null ? ms(t.startsAt) - LOBBY_OPENS_BEFORE_MS : null;
  return opens === null || n >= opens ? "lobby" : "upcoming";
}

const ADMIN_PHASE: Record<TournamentPhase, AdminPhase> = {
  upcoming: "scheduled",
  lobby: "lobby",
  live: "live",
  finishing: "live",
  finished: "completed",
  cancelled: "cancelled",
};

export const adminPhase = (p: TournamentPhase): AdminPhase => ADMIN_PHASE[p];

/** The list tab a phase is shown under; cancelled tournaments are in none. */
export const listTab = (p: TournamentPhase): ListTab | null =>
  p === "live" || p === "finishing" ? "live" : p === "finished" ? "finished" : p === "cancelled" ? null : "upcoming";

/** The stored statuses behind each list tab (the TOU-1 keyset query's `status = ANY($s)`, refined by time). */
export const TAB_STATUSES: Record<ListTab, readonly TournamentStatus[]> = {
  live: ["ACTIVE"],
  upcoming: ["LOBBY"],
  finished: ["COMPLETED"],
};

export interface JoinStateInput extends PhaseInput {
  startsAt: Instant;
  lateJoinUntil: Instant | null;
  participantCount: number;
  /** NULL = no cap (legacy rows); never full. */
  maxParticipants: number | null;
}

/**
 * cancelled → `cancelled`; full → `full`; finishing / finished, or live at or after `lateJoinUntil` → `closed`;
 * live → `late_entry`; lobby / upcoming with `startsAt − now` under 10 min → `starting_soon`; else `open`.
 */
export function joinStateOf(t: JoinStateInput, now: Instant): JoinState {
  const phase = derivePhase(t, now);
  if (phase === "cancelled") return "cancelled";
  if (t.maxParticipants != null && t.participantCount >= t.maxParticipants) return "full";
  if (phase === "finishing" || phase === "finished") return "closed";
  const n = ms(now);
  if (phase === "live") {
    const until =
      t.lateJoinUntil != null
        ? ms(t.lateJoinUntil)
        : t.endsAt != null
          ? ms(t.endsAt) - LATE_JOIN_CLOSES_BEFORE_END_MS
          : null;
    return until !== null && n >= until ? "closed" : "late_entry";
  }
  return ms(t.startsAt) - n < STARTING_SOON_MS ? "starting_soon" : "open";
}

/** Whether a join is accepted in this state (the TOU-4a transaction re-checks it under the row lock). */
export const canJoin = (s: JoinState): boolean => s === "open" || s === "starting_soon" || s === "late_entry";
