// Byte-stable prompt blocks (phase-07 plan §8.5 blocks 3 and 5): the facts packets serialised with sorted keys, so
// the game block is identical bytes for every question about one game (the prompt-cache breakpoint 2 depends on
// it) and `prompt.test.ts` can snapshot it. The question is the only free text and travels in its own tag, after
// the facts, with the characters that could open or close a tag replaced.
//
// Pure: no clock, no randomness.

import { cleanQuestion, type GameFacts, type GeneralFacts, type TurnFacts } from "./facts";

/**
 * JSON with object keys sorted (recursively), no whitespace, `undefined` members dropped (as JSON.stringify does),
 * arrays in order. Non-finite numbers become null. The same value always gives the same bytes.
 */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : stableStringify(v))).join(",")}]`;
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined && typeof obj[k] !== "function")
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
  }
  return "null";
}

/** Rough token count of a block (4 characters a token), for the §8.2 size targets. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** §8.2 size targets. */
export const GAME_BLOCK_MAX_TOKENS = 3000;
/** 800 in §8.2; 900 since FIX-C round 6 (each line's material by prefix, its total, the pinned defenders). */
export const TURN_BLOCK_MAX_TOKENS = 900;

/** Block 3: the game (or general) facts, cached per thread. */
export function gameFactsBlock(facts: GameFacts | GeneralFacts): string {
  return `<${facts.kind}>\n${stableStringify(facts)}\n</${facts.kind}>`;
}

/** The question as it may appear in the prompt: cleaned, and unable to open or close a tag. */
export function questionText(text: string): string {
  return cleanQuestion(text).replace(/</g, "‹").replace(/>/g, "›");
}

/** Block 5: the turn facts and the question. The question inside the facts is cleaned the same way. */
export function turnFactsBlock(turn: TurnFacts): string {
  const facts = { ...turn, question: { kind: turn.question.kind, text: questionText(turn.question.text) } };
  return `<turn_facts>\n${stableStringify(facts)}\n</turn_facts>\n<question>\n${facts.question.text}\n</question>`;
}
