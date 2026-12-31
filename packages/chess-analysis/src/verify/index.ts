// The coach's verifier (phase-07 plan §8.4, R-VER-01…05): `verifySentence(sentence, scope)` checks one sentence of
// LLM text against the facts and returns either the moves it checked (with where each came from) or the rules it
// failed. Only verified sentences are ever shown (D1); a failed sentence is regenerated once, then replaced by the
// engine line or the template.
//
//   extract.ts    sentence → claims (moves, pieces on squares, relations, material, numbers, words, openings, leaks)
//   positions.ts  the scope, compiled once into an index of every known move and eval; board relations
//   rules.ts      V1–V11
//
// About 1 ms per sentence (the compiled scope is cached per scope object; `rules.test.ts` holds the p95 bench).
// Pure: chess.js only, browser-safe.

import { extractClaims } from "./extract";
import { compiled, type VerifyScope } from "./positions";
import { checkClaims, type Check, type Failure } from "./rules";

export type { Claims } from "./extract";
export { extractClaims, normalize } from "./extract";
export type { LineSource, MotifFact, ScopeLine, VerifyScope } from "./positions";
export { compileScope } from "./positions";
export type { Check, Failure, RuleId } from "./rules";
export { MAX_CHECKS } from "./rules";

export type VerifyResult = { ok: true; checks: Check[] } | { ok: false; failures: Failure[] };

/** Product names that read like chess words ("Mistake Bank" is not a severity claim). */
const PRODUCT_NAMES: readonly string[] = ["Mistake Bank"];

/**
 * Masks the scope's label names (and the product names) with same-length filler so the extractor reads them as no
 * claim at all; offsets are kept. Longest first, whole words, case-insensitive.
 */
export function maskLabels(sentence: string, labels: readonly string[] = []): string {
  let out = sentence;
  const names = [...PRODUCT_NAMES, ...labels].filter((x) => x.trim().length >= 3).sort((a, b) => b.length - a.length);
  for (const name of names) {
    const re = new RegExp(`(?<![\\w])${name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`, "gi");
    out = out.replace(re, (m) => m.replace(/[^\s]/g, "z"));
  }
  return out;
}

/** Verifies one sentence against a scope (see the header). */
export function verifySentence(sentence: string, scope: VerifyScope): VerifyResult {
  const { checks, failures } = checkClaims(extractClaims(maskLabels(sentence, scope.labels)), compiled(scope));
  return failures.length === 0 ? { ok: true, checks } : { ok: false, failures };
}

/** Verifies every sentence of an answer; `failed` lists the indexes of the sentences that did not pass. */
export function verifySentences(
  sentences: readonly string[],
  scope: VerifyScope,
): { results: VerifyResult[]; failed: number[] } {
  const results = sentences.map((s) => verifySentence(s, scope));
  return { results, failed: results.flatMap((r, i) => (r.ok ? [] : [i])) };
}
