// Which side the member drills (phase-08 plan §8.8, S11). Browser-safe (`/opening/user-color`): no chess.js, no
// ts-fsrs, no zod.
//
// The user plays the side that made the LAST ply of the opening's own `pgn` (its definition), not of the longer
// `drillLine`: Italian (1.e4 e5 2.Nf3 Nc6 3.Bc4, 5 plies) → White; Sicilian (1.e4 c5, 2 plies) → Black; Queen's
// Gambit (1.d4 d5 2.c4, 3 plies) → White. When the user is Black, White's first move autoplays.

export type DrillColor = "w" | "b";

/** The side that played ply `plies` from the standard start (odd → White, even → Black). */
export function userColorOf(pgnPlies: number): DrillColor {
  if (!Number.isInteger(pgnPlies) || pgnPlies < 1) throw new RangeError(`an opening has at least one ply (got ${pgnPlies})`);
  return pgnPlies % 2 === 1 ? "w" : "b";
}

/** True when ply index `i` (0-based from the standard start) is the user's: White's are 0, 2, 4 … */
export function isUserPly(i: number, userColor: DrillColor): boolean {
  return (i % 2 === 0) === (userColor === "w");
}

/** Black drills: White's first move plays by itself before the user's first turn. */
export function opponentMovesFirst(userColor: DrillColor): boolean {
  return userColor === "b";
}

/** How many of `plies` the user plays ("{k} of 5 White moves"). */
export function userMoveCount(plies: number, userColor: DrillColor): number {
  const n = Math.max(0, Math.floor(plies));
  return userColor === "w" ? Math.ceil(n / 2) : Math.floor(n / 2);
}

/** "White" / "Black". */
export function colorName(c: DrillColor): "White" | "Black" {
  return c === "w" ? "White" : "Black";
}

/** "2 of 5 White moves" (the drill's progress line, S11). */
export function drillProgressLabel(done: number, total: number, userColor: DrillColor): string {
  return `${done} of ${total} ${colorName(userColor)} ${total === 1 ? "move" : "moves"}`;
}
