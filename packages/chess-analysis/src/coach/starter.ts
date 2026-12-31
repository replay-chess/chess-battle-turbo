// The phone starter (phase-07 plan §4.2.8 "Starter", §4.2.7 "Clean game"): the coach's first words on an empty
// thread, a fixed template filled from the review. UI text only: the opponent's name is the display name from the
// database (rendered as text by React), and it never goes to the LLM (D15).
//
//   error move   "I’ve been through your game against {opponent}. This is the moment that mattered: after
//                {prevMoveLabel} you played {moveLabel}, and the review marked it {a/an} {severityWord}."
//                + "Ask me why, pick a question, or play a move on the board to ask “what if”. Every answer is
//                checked against the engine before you see it."
//   clean game   "I’ve been through your game against {opponent}. No mistakes went into your Mistake Bank. Your best
//                decision: {move}." + the same second sentence without "Ask me why, ".
//   otherwise    "I’ve been through your game against {opponent}." + "Ask about this position, …"
//
// Pure.

import { article } from "../text/facts";

/** The contract's `PlyView.starter` (≤ 3 sentences). */
export interface StarterView {
  sentences: string[];
}

export const STARTER_CHECKED = "Every answer is checked against the engine before you see it.";

export type StarterInput =
  | {
      kind: "error";
      opponent: string;
      /** "18…Bg3", or null at the first ply. */
      prevMove: string | null;
      /** "19.Qd2". */
      move: string;
      /** "miss", "blunder" … (words.ts `severityWord`). */
      severity: string;
    }
  | { kind: "clean"; opponent: string; bestMove: string | null }
  | { kind: "position"; opponent: string };

function opener(opponent: string): string {
  const name = opponent.trim() || "your opponent";
  return `I’ve been through your game against ${name}.`;
}

/** The starter's sentences. */
export function starterText(input: StarterInput): StarterView {
  if (input.kind === "error") {
    const after = input.prevMove ? `after ${input.prevMove} ` : "";
    return {
      sentences: [
        `${opener(input.opponent)} This is the moment that mattered: ${after}you played ${input.move}, and the review marked it ${article(input.severity)}.`,
        `Ask me why, pick a question, or play a move on the board to ask “what if”. ${STARTER_CHECKED}`,
      ],
    };
  }
  if (input.kind === "clean") {
    const best = input.bestMove ? ` Your best decision: ${input.bestMove}.` : "";
    return {
      sentences: [
        `${opener(input.opponent)} No mistakes went into your Mistake Bank.${best}`,
        `Pick a question, or play a move on the board to ask “what if”. ${STARTER_CHECKED}`,
      ],
    };
  }
  return {
    sentences: [
      opener(input.opponent),
      `Ask about this position, pick a question, or play a move on the board to ask “what if”. ${STARTER_CHECKED}`,
    ],
  };
}
