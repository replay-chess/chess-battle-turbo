// The game's one deciding moment (coach round 11, judge finding 9: the archive headline said "Missed Bd2 · move 9" while
// the summary said "12…Qa4 decided the game", +5.6 after 13.Nxf4). One rule names THE moment of a game everywhere: the
// archive and review headline (review.ts), the template summary's turning point, the review text's summary and the
// coach's "decisive" claim (coach/claims.ts computes the same `decisivePly` ?? `turningPly`; see the tests).
//
//   1. a move decided the game (text/why.ts `decisivePly`): in a loss, the member's point of no return; in a win, the
//      opponent's (the last ply after which the loser's Win% never got back to 30, when it is the loser's own move);
//   2. else (a draw, a resignation or loss on time in a position that was not lost) the member's own move that turned it:
//      the largest Win% drop of the member's moves, when it is more than TURNED_MIN_DROP points;
//   3. else none.
import { evalFor, type Color } from "../codec";
import { winPct } from "../winpct";
import { decisivePly } from "./why";

/** A move must lose more than this many Win% points to be the one the game turned on (claims.ts `turningPly`). */
export const TURNED_MIN_DROP = 20;

export interface DecidingMoment {
  ply: number;
  /** Whose move it was. */
  by: "member" | "opponent";
  /** True: no move decided the game; this is the member's move it turned on (rule 2). */
  turned: boolean;
}

/**
 * The deciding moment of `member`'s game (see the header), or null. `evals` are the stored evals of positions 0 … n
 * (White POV); ply k leads from position k to k + 1.
 */
export function decidingMoment(
  evals: readonly number[],
  member: Color,
  result: "win" | "loss" | "draw" | null,
  moverOf: (ply: number) => Color,
): DecidingMoment | null {
  const opp: Color = member === "w" ? "b" : "w";
  const decided = result === "loss" ? decisivePly(evals, member, "loss", moverOf) : result === "win" ? decisivePly(evals, opp, "loss", moverOf) : null;
  if (decided !== null) return { ply: decided, by: moverOf(decided) === member ? "member" : "opponent", turned: false };
  let best: number | null = null;
  let drop = TURNED_MIN_DROP;
  for (let p = 0; p + 1 < evals.length; p++) {
    if (moverOf(p) !== member) continue;
    const d = Math.max(0, winPct(evalFor(evals[p] as number, member)) - winPct(evalFor(evals[p + 1] as number, member)));
    if (d > drop) {
      drop = d;
      best = p;
    }
  }
  return best === null ? null : { ply: best, by: "member", turned: true };
}
