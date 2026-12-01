// Time class, rating pool and labels (plan 8.11). estimated = initialSeconds + 40 × incrementSeconds.

import type { WireTimeClass } from "../machine/types";

/** Stored enum (`Game.timeClass`, data-model). DAILY is written only by imports (P4). */
export type TimeClass = "BULLET" | "BLITZ" | "RAPID" | "CLASSICAL" | "DAILY" | "UNTIMED";
export type Pool = "Bullet" | "Blitz" | "Rapid";

export interface TimeControlSeconds {
  initialSeconds: number;
  incrementSeconds: number;
}

export function estimatedSeconds(tc: TimeControlSeconds): number {
  return tc.initialSeconds + 40 * tc.incrementSeconds;
}

export function timeClassOf(tc: TimeControlSeconds | null): TimeClass {
  if (!tc) return "UNTIMED";
  const e = estimatedSeconds(tc);
  if (e < 180) return "BULLET";
  if (e < 480) return "BLITZ";
  if (e < 1500) return "RAPID";
  return "CLASSICAL";
}

export function wireTimeClass(tc: TimeClass): WireTimeClass {
  switch (tc) {
    case "BULLET":
      return "bullet";
    case "BLITZ":
      return "blitz";
    case "RAPID":
      return "rapid";
    case "CLASSICAL":
    case "DAILY":
      return "classical";
    case "UNTIMED":
      return "untimed";
  }
}

/** Pool for labels and P9 ratings; CLASSICAL is grouped under Rapid (the design files 30+0 there). */
export function poolOf(tc: TimeClass | WireTimeClass): Pool | null {
  switch (tc.toUpperCase()) {
    case "BULLET":
      return "Bullet";
    case "BLITZ":
      return "Blitz";
    case "RAPID":
    case "CLASSICAL":
      return "Rapid";
    default:
      return null;
  }
}

/** "5+3" (minutes + increment seconds); sub-minute or odd starts show seconds ("15s+0"). */
export function tcLabel(tc: TimeControlSeconds | null): string {
  if (!tc) return "";
  const base = tc.initialSeconds % 60 === 0 ? String(tc.initialSeconds / 60) : `${tc.initialSeconds}s`;
  return `${base}+${tc.incrementSeconds}`;
}

/** "Blitz 5+3"; untimed → "Untimed". */
export function timeLabel(tc: TimeControlSeconds | null): string {
  if (!tc) return "Untimed";
  return `${poolOf(timeClassOf(tc)) ?? ""} ${tcLabel(tc)}`.trim();
}

/** The nine time controls of the design (plan 8.11), in display order. */
export const DESIGN_TIME_CONTROLS: readonly TimeControlSeconds[] = [
  { initialSeconds: 60, incrementSeconds: 0 },
  { initialSeconds: 120, incrementSeconds: 1 },
  { initialSeconds: 180, incrementSeconds: 0 },
  { initialSeconds: 180, incrementSeconds: 2 },
  { initialSeconds: 300, incrementSeconds: 0 },
  { initialSeconds: 300, incrementSeconds: 3 },
  { initialSeconds: 600, incrementSeconds: 0 },
  { initialSeconds: 900, incrementSeconds: 10 },
  { initialSeconds: 1800, incrementSeconds: 0 },
];

// ── P9 (phase-09 plan 8.1): the nine presets by key, their labels, and the rating pool ──

/** The nine time-control presets of the Play hub (phase-09 plan 8.1), key → [initial seconds, increment seconds]. */
export const TC_PRESETS = {
  "1+0": [60, 0],
  "2+1": [120, 1],
  "3+0": [180, 0],
  "3+2": [180, 2],
  "5+0": [300, 0],
  "5+3": [300, 3],
  "10+0": [600, 0],
  "15+10": [900, 10],
  "30+0": [1800, 0],
} as const satisfies Record<string, readonly [number, number]>;

export type TcPreset = keyof typeof TC_PRESETS;

/** The preset keys in display order (the same order as `DESIGN_TIME_CONTROLS`). */
export const TC_PRESET_KEYS = Object.keys(TC_PRESETS) as readonly TcPreset[];

export function isTcPreset(x: unknown): x is TcPreset {
  return typeof x === "string" && Object.prototype.hasOwnProperty.call(TC_PRESETS, x);
}

/** The preset's clock as `{initialSeconds, incrementSeconds}`. */
export function presetSeconds(p: TcPreset): TimeControlSeconds {
  const [initialSeconds, incrementSeconds] = TC_PRESETS[p];
  return { initialSeconds, incrementSeconds };
}

/** The preset key of a clock, or null when it is not one of the nine. */
export function presetOf(tc: TimeControlSeconds | null): TcPreset | null {
  if (!tc) return null;
  for (const key of TC_PRESET_KEYS) {
    const [i, inc] = TC_PRESETS[key];
    if (i === tc.initialSeconds && inc === tc.incrementSeconds) return key;
  }
  return null;
}

/** "5 min + 3 s per move"; "1 min per side" without an increment. */
export function longTcLabel(tc: TimeControlSeconds): string {
  const base = tc.initialSeconds % 60 === 0 ? `${tc.initialSeconds / 60} min` : `${tc.initialSeconds} s`;
  return tc.incrementSeconds > 0 ? `${base} + ${tc.incrementSeconds} s per move` : `${base} per side`;
}

/** `{label: "5+3", long: "5 min + 3 s per move"}`. */
export function presetLabel(p: TcPreset): { label: TcPreset; long: string } {
  return { label: p, long: longTcLabel(presetSeconds(p)) };
}

/** The rating pool, as the `TimeClass` enum value `player_ratings.pool` stores. */
export type RatingPool = "BULLET" | "BLITZ" | "RAPID";

/**
 * The rating pool of a stored or wire time class: CLASSICAL (a 30+0 game is stored CLASSICAL) is rated in RAPID;
 * DAILY and UNTIMED are never rated. Same rule as `poolOf`, in the DB enum's spelling.
 */
export function ratingPoolOf(tc: TimeClass | WireTimeClass): RatingPool | null {
  switch (tc.toUpperCase()) {
    case "BULLET":
      return "BULLET";
    case "BLITZ":
      return "BLITZ";
    case "RAPID":
    case "CLASSICAL":
      return "RAPID";
    default:
      return null;
  }
}

/** The rating pool of a preset (1+0, 2+1 Bullet; 3+0 … 5+3 Blitz; 10+0, 15+10, 30+0 Rapid). */
export function presetPool(p: TcPreset): RatingPool {
  return ratingPoolOf(timeClassOf(presetSeconds(p)))!;
}
