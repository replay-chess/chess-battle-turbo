// Colour assignment (phase-09 plan 8.4). w+w and b+b never pair. A fixed preference wins; two `random` players go by
// their colour balance over the last 10 rated games (the one with more Whites gets Black), then by the game ref's hash.

import { fnv1a32 } from "./hash";
import type { ColorHistory, ColorPref, Side } from "./types";

export function colorsCompatible(a: ColorPref, b: ColorPref): boolean {
  return !(a === "w" && b === "w") && !(a === "b" && b === "b");
}

export function assignColors<E extends { userRef: string; color: ColorPref }>(
  a: E,
  b: E,
  hist: ColorHistory,
  ref: string,
): { white: E; black: E } {
  if (a.color === "w" || b.color === "b") return { white: a, black: b };
  if (a.color === "b" || b.color === "w") return { white: b, black: a };
  const ba = hist.balance(a.userRef);
  const bb = hist.balance(b.userRef);
  if (ba !== bb) return ba < bb ? { white: a, black: b } : { white: b, black: a };
  return (fnv1a32(ref) & 1) === 0 ? { white: a, black: b } : { white: b, black: a };
}

/** whites − blacks over the last `window` colours (oldest first); the socket's `colorHistory.ts` keeps the list. */
export function colorBalance(recent: readonly Side[], window = 10): number {
  let n = 0;
  for (const c of recent.slice(-window)) n += c === "w" ? 1 : -1;
  return n;
}
