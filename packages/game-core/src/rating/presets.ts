// Glicko-2 configs, one per rated activity (phase-05 plan §8.7). `glicko2.ts` holds no constants; a phase adds its
// preset here and changes nothing else (P9 adds `GAME` with its own τ 0.75 and RD floor 45).
import type { GlickoConfig } from "./glicko2";

/** Puzzle rating (P5): τ 0.5, RD kept within 50–350, volatility capped at 0.1. */
export const PUZZLE: Readonly<GlickoConfig> = Object.freeze({ tau: 0.5, rdFloor: 50, rdCeil: 350, sigmaMax: 0.1 });

/** P9's extra knobs for game ratings, read by its helpers around `glicko2()` (never by `glicko2()` itself). */
export interface GameRatingExtras {
  /** Inactivity: one empty rating period per this many idle days (`inactivity.ts` `inflateForIdle`). */
  idlePeriodDays: number;
  /** The stored rating is clamped to [min, max] after a game (`game.ts` `updateAfterGame`). */
  clamp: readonly [number, number];
}

/**
 * Game ratings (phase-09 plan 8.6): τ 0.75 (inside Glickman's 0.3–1.2; higher than PUZZLE's 0.5 so the volatility
 * follows members who improve quickly), RD within 45–350, volatility ≤ 0.1, one idle period per 7 days, rating clamped
 * to 100–3200. Our documented choices; see `CLEANROOM.md`.
 */
export const GAME: Readonly<GlickoConfig & GameRatingExtras> = Object.freeze({
  tau: 0.75,
  rdFloor: 45,
  rdCeil: 350,
  sigmaMax: 0.1,
  idlePeriodDays: 7,
  clamp: Object.freeze([100, 3200] as const),
});
