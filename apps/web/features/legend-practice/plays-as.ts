// P8 (phase-08 S3/S4, FIX-2): the player bars' "· as <name>" chips of a legend practice game.

import type { LegendBlock } from "@repo/contracts/http/games";

/**
 * Who the member plays as: the hero when the member has the hero's side, the opponent otherwise. A rematch flips the
 * member's colour (phase-08 §7.3 "Rematch colour = the opposite of the parent's member colour"), so game 2 of
 * Kasparov–Topalov is played "as Topalov". Without a colour (a spectator) the hero's side is assumed.
 */
export function legendPlaysAs(
  legend: Pick<LegendBlock, "heroName" | "opponentName" | "heroSide">,
  myColor: "w" | "b" | undefined,
): { me: string; opp: string } {
  const asHero = (myColor ?? legend.heroSide) === legend.heroSide;
  return asHero ? { me: legend.heroName, opp: legend.opponentName } : { me: legend.opponentName, opp: legend.heroName };
}
