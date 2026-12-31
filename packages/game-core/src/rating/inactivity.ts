// Inactivity (phase-09 plan 8.6 step 0): one empty rating period per `idlePeriodDays` idle days. A player at RD 45
// idle for a year comes back at RD ≈ 88, idle for three years at ≈ 138. Seed rows (games = 0) are never inflated.
// Pure: the caller passes the times (epoch ms).

import { GLICKO_SCALE } from "./glicko2";
import { GAME, type GameRatingExtras } from "./presets";
import type { GlickoConfig } from "./glicko2";

const DAY_MS = 86_400_000;

export interface IdleState {
  rd: number;
  vol: number;
  games: number;
}

/** Idle rating periods between `updatedAt` and `now` (fractional; 0 when `now` is earlier). */
export function idlePeriods(updatedAt: number, now: number, cfg: Pick<GameRatingExtras, "idlePeriodDays"> = GAME): number {
  return Math.max(0, (now - updatedAt) / DAY_MS) / cfg.idlePeriodDays;
}

/** φ = min(√(φ² + t·σ²), rdCeil/q) with t idle periods; returns the state with the inflated RD. */
export function inflateForIdle<T extends IdleState>(
  state: T,
  updatedAt: number,
  now: number,
  cfg: Pick<GlickoConfig, "rdCeil"> & Pick<GameRatingExtras, "idlePeriodDays"> = GAME,
): T {
  if (state.games <= 0) return state;
  const t = idlePeriods(updatedAt, now, cfg);
  if (t === 0) return state;
  const phi = state.rd / GLICKO_SCALE;
  const inflated = Math.min(Math.sqrt(phi * phi + t * state.vol * state.vol), cfg.rdCeil / GLICKO_SCALE);
  return { ...state, rd: inflated * GLICKO_SCALE };
}
