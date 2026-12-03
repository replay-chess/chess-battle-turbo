// The lesson-complete sentence (phase-08 plan S8, §8.7 `buildCompleteSentence`). Browser-safe (`/lesson/sentence`):
// no ts-fsrs, no zod, no chess.js; the move labels come from the steps' SAN.
//
//   "You found {firstTry} of {Legend}'s {n} moves on the first try"
//   + hints = 1 → " and used one hint on 16.Qb8+"   ·   hints > 1 → " and used {k} hints"
//   + shown > 0 → "; the coach showed you {list}"
//   + "."
//   A checkpoint found after a wrong try (`after_wrong`, no star lost) is named too, between the first-try count and the
//   hints: " and 13.Rxd7 after a wrong try" (+ "," before the hint clause), and the sentence ends "Wrong tries don't
//   cost a star." The plan's builder left those checkpoints out, so a run with a wrong try read "found 1 of 3" next to
//   2 or 3 stars (staging pass 8-9-11 M6); the plan's own examples have no wrong try and are unchanged.
//
// Board example: results {25: first_try, 31: hint, 33: first_try} over the Opera Game (13.Rxd7, 16.Qb8+, 17.Rd8#) →
// "You found 2 of Morphy's 3 moves on the first try and used one hint on 16.Qb8+."
import type { CheckpointResult } from "./stars";

/** What the sentence needs of a step: its ply number (1 = White's first move), SAN and whether it is a checkpoint. */
export interface SentenceStep {
  ply: number;
  san: string;
  checkpoint: unknown;
}

/** "16.Qb8+" for White's ply 31, "16…Nxb8" for Black's ply 32 (the board's `moveNo`). */
export function moveLabel(ply: number, san: string): string {
  const i = ply - 1;
  return `${Math.floor(i / 2) + 1}${i % 2 ? "…" : "."}${san}`;
}

/** "a", "a and b", "a, b and c". */
export function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The possessive of a legend's short name: "Morphy's", "Fischer's"; a name ending in s takes an apostrophe only ("Carlos'"). */
export function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

/**
 * The S8 sentence for one completed run. `results` are keyed by checkpoint ply; `steps` give each ply's SAN, in any
 * order. Only the lesson's checkpoints count (`n`), and checkpoints with no result are neither found nor hinted.
 */
export function buildCompleteSentence(
  results: Readonly<Record<number, CheckpointResult>>,
  steps: readonly SentenceStep[],
  legend: { short: string },
): string {
  const checkpoints = steps.filter((s) => s.checkpoint).sort((a, b) => a.ply - b.ply);
  const n = checkpoints.length;
  const label = (s: SentenceStep) => moveLabel(s.ply, s.san);
  const firstTry = checkpoints.filter((s) => results[s.ply] === "first_try").length;
  const hinted = checkpoints.filter((s) => results[s.ply] === "hint");
  const shown = checkpoints.filter((s) => results[s.ply] === "shown");
  const afterWrong = checkpoints.filter((s) => results[s.ply] === "after_wrong");

  let out = `You found ${firstTry} of ${possessive(legend.short)} ${n} ${n === 1 ? "move" : "moves"} on the first try`;
  if (afterWrong.length > 0) out += ` and ${joinList(afterWrong.map(label))} after ${afterWrong.length === 1 ? "a wrong try" : "wrong tries"}`;
  const comma = afterWrong.length > 0 ? "," : "";
  if (hinted.length === 1) out += `${comma} and used one hint on ${label(hinted[0]!)}`;
  else if (hinted.length > 1) out += `${comma} and used ${hinted.length} hints`;
  if (shown.length > 0) out += `; the coach showed you ${joinList(shown.map(label))}`;
  // The stars rule (./stars.ts): a wrong try costs nothing. Said outright, so "3 of 3 stars" beside "found 1 on the
  // first try" never reads as a contradiction (staging pass 8-9-11 M6).
  return afterWrong.length > 0 ? `${out}. Wrong tries don't cost a star.` : `${out}.`;
}
