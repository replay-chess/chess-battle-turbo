// OpeningStepper's pure helpers (P8 plan S10): move labels, the idea per step, the stepper keys and the last-move
// squares. No React, no chess.js. Unit-tested in OpeningStepper.test.ts.
import type { Sq } from "@/components/board/types";

/** "3.Bc4" / "3…Bc5" for ply index `i` (0-based). */
export function moveLabel(i: number, san: string): string {
  return `${Math.floor(i / 2) + 1}${i % 2 ? "…" : "."}${san}`;
}

/** The idea under the board after `pl` plies: the intro at the start, else the idea of the move just played. */
export function ideaAfter(pl: number, ideas: readonly (string | null)[], intro: string): string {
  if (pl <= 0) return intro;
  return ideas[pl - 1] ?? "";
}

/** The step a key asks for, or null (not a stepper key). */
export function stepForKey(key: string, pl: number, n: number): number | null {
  switch (key) {
    case "ArrowRight":
      return Math.min(n, pl + 1);
    case "ArrowLeft":
      return Math.max(0, pl - 1);
    case "Home":
      return 0;
    case "End":
      return n;
    default:
      return null;
  }
}

/** The last move's squares for the board highlight. */
export function lastMoveOf(uci: string | undefined): readonly [Sq, Sq] | null {
  return uci && /^[a-h][1-8][a-h][1-8]/.test(uci) ? [uci.slice(0, 2) as Sq, uci.slice(2, 4) as Sq] : null;
}
