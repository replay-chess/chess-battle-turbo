// The clean game's best decision and the clean-loss line (phase-03 plan §8.6).
//
//   bestDecision  "Your best decision: {move}{suffix}." with move = "16.Qb8+" (move number and SAN) and suffix:
//                 a BRILLIANT after which the member has a forced mate → ", a sacrifice that forced mate";
//                 any other BRILLIANT → ", a sound sacrifice" (the BRILLIANT reason, §8.4);
//                 a GREAT → ", the only move that held";
//                 otherwise nothing.
//   clean_loss    "You kept the balance; the result came from elsewhere." for a clean game the member lost (no
//                 moment to learn from, yet the result went the other way: a flag, a late resignation); with the
//                 ending known, a line that names it (cleanLossLine).
// For the Opera fixture: "Your best decision: 16.Qb8+, a sacrifice that forced mate."

import { evalFor, isMateEval, J, moveLabel, type Color, type JudgementCode } from "../codec";

export const CLEAN_LOSS_LINE = "You kept the balance; the result came from elsewhere.";

/**
 * How a clean game the member LOST ended, from the member's side (games."endMethod" of the loss): the clean-loss line
 * names it instead of "came from elsewhere", which read wrong after the member's own resignation (2026-12-03 staging,
 * old m10). Null (unknown, or any other ending) keeps CLEAN_LOSS_LINE.
 */
export type CleanLossEnd = "resignation" | "timeout" | "abandoned";

const CLEAN_LOSS_BY_END: Record<CleanLossEnd, string> = {
  resignation: "You kept the balance; the game ended by resignation, not on the board.",
  timeout: "You kept the balance; the clock decided this one.",
  abandoned: "You kept the balance; the game ended when you left it.",
};

/** The clean-loss line for how the game ended. */
export function cleanLossLine(end: CleanLossEnd | null | undefined): string {
  return end ? CLEAN_LOSS_BY_END[end] : CLEAN_LOSS_LINE;
}

/** Every clean-loss line (for readers that must recognise one, e.g. the review's clean note). */
export const CLEAN_LOSS_LINES: readonly string[] = [CLEAN_LOSS_LINE, ...Object.values(CLEAN_LOSS_BY_END)];

/** games."endMethod" (Prisma enum text) of a member's loss → CleanLossEnd, or null. */
export function cleanLossEndOf(endMethod: string | null | undefined): CleanLossEnd | null {
  switch (endMethod) {
    case "RESIGNATION":
      return "resignation";
    case "TIMEOUT":
      return "timeout";
    case "ABANDONED":
      return "abandoned";
    default:
      return null;
  }
}
/** ReviewContentV1 `bestDecision` is ≤ 200 characters. */
export const BEST_DECISION_MAX = 200;

export interface BestDecisionInput {
  /** Ply offset of the best decision (moments.ts bestPly). */
  ply: number;
  startPly: number;
  san: string;
  code: JudgementCode;
  /** Stored eval after the ply (White POV). */
  evalAfter: number;
  member: Color;
}

/** "16.Qb8+": the move label and SAN of a ply. */
export function moveText(ply: number, startPly: number, san: string): string {
  return `${moveLabel(ply, startPly)}${san}`;
}

export function bestDecisionText(b: BestDecisionInput): string {
  const after = evalFor(b.evalAfter, b.member);
  const suffix =
    b.code === J.BRILLIANT
      ? isMateEval(after) && after > 0
        ? ", a sacrifice that forced mate"
        : ", a sound sacrifice"
      : b.code === J.GREAT
        ? ", the only move that held"
        : "";
  return `Your best decision: ${moveText(b.ply, b.startPly, b.san)}${suffix}.`;
}
