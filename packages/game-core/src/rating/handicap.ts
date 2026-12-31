// Position handicap for rated games from a legend position (phase-09 plan 8.6). The pool's `balanceCp` (White's view)
// becomes an equivalent rating edge, applied by shifting the opponent's rating that `glicko2()` sees:
// rⱼ′ = rⱼ − edge. That is exactly the expected score E = 1 / (1 + exp(−g(φⱼ)(μ + h − μⱼ))) with h = edge / q, so P5's
// update formula needs no change. Pure; no dependencies.

import { GLICKO_SCALE } from "./glicko2";

type Side = "w" | "b";

/** The win-percent curve's slope (the same `WIN_K` as `@repo/chess-analysis`, see its README). */
export const WIN_CURVE_K = 0.00368208;
/** Evaluations beyond ±1000 cp read as ±1000. */
export const MAX_EVAL_CP = 1000;
/** The rating edge is clamped to ±300. */
export const MAX_EDGE_ELO = 300;

/** winningChances(cp) = 2 / (1 + exp(−k·cp)) − 1, in [−1, 1], cp clamped to ±1000. */
export function winningChances(cp: number): number {
  const x = Math.max(-MAX_EVAL_CP, Math.min(MAX_EVAL_CP, cp));
  return 2 / (1 + Math.exp(-WIN_CURVE_K * x)) - 1;
}

/**
 * The rating edge (Elo points) the position gives White: p = 0.5 + 0.5·winningChances(cp), edge = 400·log₁₀(p/(1−p)),
 * clamped to ±300. 0 cp → 0; 100 cp → ≈ +64; 150 cp → ≈ +96.
 */
export function edgeEloForWhite(balanceCp: number): number {
  const p = 0.5 + 0.5 * winningChances(balanceCp);
  const edge = 400 * Math.log10(p / (1 - p));
  const clamped = Math.max(-MAX_EDGE_ELO, Math.min(MAX_EDGE_ELO, edge));
  return clamped === 0 ? 0 : clamped; // no −0
}

/** The edge for `side`: positive when the position favours it. A standard start (`null`) gives 0. */
export function edgeEloFor(balanceCp: number | null, side: Side): number {
  if (balanceCp === null) return 0;
  const w = edgeEloForWhite(balanceCp);
  return side === "w" ? w : w === 0 ? 0 : -w;
}

/** The opponent as `glicko2()` sees it: rating shifted down by my edge. */
export function shiftOpponent<T extends { r: number }>(opp: T, edgeElo: number): T {
  return { ...opp, r: opp.r - edgeElo };
}

/** g(φ) of the Glicko-2 paper. */
export function gOf(phi: number): number {
  return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
}

/** E in the h-term form: 1 / (1 + exp(−g(φⱼ)(μ + h − μⱼ))), h = edge / q (all on the Glicko-2 scale). */
export function expectedWithEdge(r: number, rOpp: number, rdOpp: number, edgeElo: number): number {
  const mu = (r - 1500) / GLICKO_SCALE;
  const muJ = (rOpp - 1500) / GLICKO_SCALE;
  const h = edgeElo / GLICKO_SCALE;
  return 1 / (1 + Math.exp(-gOf(rdOpp / GLICKO_SCALE) * (mu + h - muJ)));
}

/** E in the opponent-shift form that `updateAfterGame` uses: the plain E against rⱼ − edge. */
export function expectedWithShift(r: number, rOpp: number, rdOpp: number, edgeElo: number): number {
  const mu = (r - 1500) / GLICKO_SCALE;
  const muJ = (shiftOpponent({ r: rOpp }, edgeElo).r - 1500) / GLICKO_SCALE;
  return 1 / (1 + Math.exp(-gOf(rdOpp / GLICKO_SCALE) * (mu - muJ)));
}
