// How ratings read (phase-09 plan 8.8): round(rating), "?" while provisional (fewer than 5 rated games), the delta as
// "(+8)" / "(−8)" with U+2212 / "(0)", the result-card line "Blitz 1184 → 1192 (+8)", and the headline pool for the
// shell and Home (the pool with the most rated games; ties → Blitz; nothing → hidden).

import type { RatingPool } from "../rules/timeClass";
import { isProvisional } from "./game";

/** U+2212 MINUS SIGN (typographic minus, not the hyphen). */
export const MINUS = "−";

const POOL_LABEL: Record<RatingPool, string> = { BULLET: "Bullet", BLITZ: "Blitz", RAPID: "Rapid" };

export function poolLabel(pool: RatingPool): string {
  return POOL_LABEL[pool];
}

/** "1184", or "1184?" while provisional. */
export function ratingText(rating: number, games: number): string {
  return `${Math.round(rating)}${isProvisional(games) ? "?" : ""}`;
}

/** "+8", "−8" (U+2212), "0" (archive rows). */
export function signedDelta(delta: number): string {
  const d = Math.round(delta);
  if (d > 0) return `+${d}`;
  if (d < 0) return `${MINUS}${-d}`;
  return "0";
}

/** "(+8)", "(−8)", "(0)". */
export function formatDelta(delta: number): string {
  return `(${signedDelta(delta)})`;
}

/** "Blitz 1184 → 1192 (+8)" (V3Game result card); the values are the rounded before and after. */
export function ratingChangeLine(pool: RatingPool, before: number, after: number): string {
  const b = Math.round(before);
  const a = Math.round(after);
  return `${poolLabel(pool)} ${b} → ${a} ${formatDelta(a - b)}`;
}

export interface PoolRow {
  pool: RatingPool;
  rating: number;
  games: number;
}

/** Ties go to Blitz, then Rapid, then Bullet. */
const TIE_ORDER: readonly RatingPool[] = ["BLITZ", "RAPID", "BULLET"];

/** The pool with the most rated games (seed rows count with 0 games); ties → Blitz; no rows → null. */
export function headlinePool(rows: readonly PoolRow[]): RatingPool | null {
  let best: PoolRow | null = null;
  for (const pool of TIE_ORDER) {
    const row = rows.find((r) => r.pool === pool);
    if (row && (best === null || row.games > best.games)) best = row;
  }
  return best?.pool ?? null;
}

/** "Blitz 1184" / "Blitz 1184?" for the shell and Home; null hides it. */
export function headlineLabel(rows: readonly PoolRow[]): string | null {
  const pool = headlinePool(rows);
  if (pool === null) return null;
  const row = rows.find((r) => r.pool === pool)!;
  return `${poolLabel(pool)} ${ratingText(row.rating, row.games)}`;
}
