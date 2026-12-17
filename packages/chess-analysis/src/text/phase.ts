// The phase line (phase-03 plan §8.7 "Phase line"): one token per phase, joined with " · ", first letter upper case:
// "Opening equal · middlegame lost the thread · endgame not reached".
//
// Per phase, from the member's phase accuracy a (accuracy.ts `phaseAccuracy`, −1 = not reached) and the Win% swing
// s = Win% at the phase's last position − Win% at its first position (member POV), first match:
//   not reached   "{phase} not reached"
//   s ≤ −25       "{phase} lost the thread"
//   a member move in the phase lost ≥ 25 Win% (round 10: before "won it"/"gained ground" too)   "{phase} slipped"
//   s ≥ +25       "{phase} won it" when the member won the game; otherwise "{phase} gained ground" (2026-12-15
//                 staging: "Middlegame won it" on a game the member lost by resignation; the token follows the result
//                 from the member's side, and an unknown result never claims a win)
//   a member move in the phase lost ≥ 25 Win% (round 8, run 6: "middlegame solid" on a game the member threw
//                 +4.6 away at move 10)   "{phase} slipped"
//   a ≥ 90        "{phase} solid"
//   a ≥ 75        "{phase} equal"
//   else          "{phase} slipped"
// The accuracy compared is the rounded one the screens show. The phase slices are `phaseBounds` (accuracy.ts), the
// same ones phase accuracy is computed on.

import { PHASE_NOT_REACHED, phaseBounds } from "../accuracy";
import type { Color } from "../codec";
import type { MemberResult } from "./summary";

export const PHASE_NAMES = ["opening", "middlegame", "endgame"] as const;
export const PHASE_SWING = 25;
export const PHASE_SOLID_FROM = 90;
export const PHASE_EQUAL_FROM = 75;
/** ReviewContentV1 `phaseLine` is ≤ 120 characters. */
export const PHASE_LINE_MAX = 120;

export interface PhaseLineInput {
  /** White-POV Win% per position 0 … plies (winpct.ts winSeries). */
  series: readonly number[];
  division: { middlegamePly: number | null; endgamePly: number | null };
  /** The member's phase accuracy (accuracy.ts phaseAccuracy; −1 = not reached). */
  phaseAccuracy: readonly [number, number, number] | readonly number[];
  side: Color;
  /** The game's result for the member (null or omitted = unknown): only a win lets a phase have "won it". */
  result?: MemberResult | null;
  /** Who moves from position 0 (default White): which one-ply drops are the member's own moves. */
  startMover?: Color;
}

function token(name: string, acc: number, swing: number, result: MemberResult | null, worstDrop = 0): string {
  if (acc === PHASE_NOT_REACHED) return `${name} not reached`;
  if (swing <= -PHASE_SWING) return `${name} lost the thread`;
  // (Round 10, item 12, run 9: "Opening gained ground" on the phase that held 10.Bh6, the move the summary says the
  // game turned on: a phase where the member's own move lost 25 Win% or more has slipped, whatever the swing after.)
  if (worstDrop >= PHASE_SWING) return `${name} slipped`;
  if (swing >= PHASE_SWING) return result === "win" ? `${name} won it` : `${name} gained ground`;
  const a = Math.round(acc);
  if (a >= PHASE_SOLID_FROM) return `${name} solid`;
  if (a >= PHASE_EQUAL_FROM) return `${name} equal`;
  return `${name} slipped`;
}

/** The Win% swing of each phase from the member's point of view (0 for a phase not reached). */
export function phaseSwings(input: Omit<PhaseLineInput, "phaseAccuracy">): [number, number, number] {
  const mine = (i: number) => {
    const w = input.series[i] as number;
    return input.side === "w" ? w : 100 - w;
  };
  return phaseBounds(input.series.length - 1, input.division).map(([from, to]) =>
    to > from ? mine(to) - mine(from) : 0,
  ) as [number, number, number];
}

/** The member's largest one-move Win% loss within each phase (their own moves only; 0 for a phase not reached). */
export function phaseWorstDrops(input: Omit<PhaseLineInput, "phaseAccuracy">): [number, number, number] {
  const mine = (i: number) => {
    const w = input.series[i] as number;
    return input.side === "w" ? w : 100 - w;
  };
  const first = input.startMover ?? "w";
  const memberMoves = (i: number) => ((i % 2 === 0) === (first === input.side));
  return phaseBounds(input.series.length - 1, input.division).map(([from, to]) => {
    let worst = 0;
    for (let i = from; i < to; i++) if (memberMoves(i)) worst = Math.max(worst, mine(i) - mine(i + 1));
    return worst;
  }) as [number, number, number];
}

export function phaseLine(input: PhaseLineInput): string {
  const swings = phaseSwings(input);
  const drops = phaseWorstDrops(input);
  const tokens = PHASE_NAMES.map((name, k) => token(name, input.phaseAccuracy[k] ?? PHASE_NOT_REACHED, swings[k]!, input.result ?? null, drops[k]!));
  const line = tokens.join(" · ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
