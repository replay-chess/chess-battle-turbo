// "Did you find the legend's move?" (phase-08 plan 8.5 `foundLegendMove`, `teaserKey`). Pure.
//   foundLegendMove: true when the member plays the hero side, the hero was to move at the start, and the member's
//   first move equals the legend move (promotion letter compared lower-case); false when it differs; null otherwise.
//   teaserKey: found · different · other_side (the member is not the hero, or the engine moved first) · graded (no
//   legend move stored).
import type { Side } from "./verify";

export interface FoundMoveInput {
  memberColor: Side;
  heroSide: Side | null;
  /** The side to move at the game's starting FEN. */
  sideToMoveAtStart: Side;
  legendMoveUci: string | null;
  /** The member's first move (UCI), null when they have not moved. */
  firstMemberMoveUci: string | null;
}

export type TeaserKey = "found" | "different" | "other_side" | "graded";

function norm(uci: string): string {
  return uci.trim().toLowerCase();
}

export function foundLegendMove(i: FoundMoveInput): boolean | null {
  if (!i.heroSide || i.memberColor !== i.heroSide) return null;
  if (i.sideToMoveAtStart !== i.heroSide) return null;
  if (!i.legendMoveUci || !i.firstMemberMoveUci) return null;
  return norm(i.firstMemberMoveUci) === norm(i.legendMoveUci);
}

export function teaserKey(i: FoundMoveInput): TeaserKey {
  if (!i.heroSide || i.memberColor !== i.heroSide || i.sideToMoveAtStart !== i.heroSide) return "other_side";
  if (!i.legendMoveUci) return "graded";
  const found = foundLegendMove(i);
  if (found === true) return "found";
  if (found === false) return "different";
  return "graded";
}
