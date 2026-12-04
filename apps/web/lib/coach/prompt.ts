// The coach prompt (phase-07 plan §8.5, D14, D15, D21; OpenRouter per interface-check §0). Blocks, in order:
//
//   1 tools        COACH_TOOLS[scope] (lib/coach/tools.ts), frozen order and text           same for everyone
//   2 system       SYSTEM_V1 (prompts/system-v1.ts), cache breakpoint 1, ttl COACH_SYSTEM_CACHE_TTL (default 5m)
//   3 user         the game (or general) facts block, `stableStringify` bytes, cache breakpoint 2 (5 min)
//   4 history      ≤ 10 earlier Q&A pairs of the thread (questions + verified sentences joined; a fallback as
//                  "[engine line shown: …]"), ≤ 1,500 tokens with the oldest dropped; no reasoning blocks; the newest
//                  history question carries cache breakpoint 3 (5 min)
//   5 user         the turn facts block + the question (no cache marker)
//   6 system       (regenerate only, D14) the failed checks, appended AFTER the last user / tool message
//
// At most 4 cache markers (3 here); a 1-hour marker (the system prompt) always comes before the 5-minute ones.
// OpenRouter forwards `cache_control` to the providers that use it; the others cache automatically or ignore it.
// Nothing in blocks 1–3 depends on the clock, randomness or the member's name (D15): the bytes are snapshotted by
// prompt.test.ts and change only with PROMPT_VERSION.
import { estimateTokens, gameFactsBlock, questionText, stableStringify, turnFactsBlock } from "@repo/chess-analysis/coach/prompt-blocks";
import type { GameFacts, GeneralFacts, TurnFacts } from "@repo/chess-analysis/coach/facts";
import type { Failure } from "@repo/chess-analysis/verify/index";
import type { ChatMessage, TextPart } from "@repo/contracts/internal/openrouter";
import { PROMPT_CANARY, PROMPT_VERSION, SYSTEM_V1 } from "./prompts/system-v1";

export { PROMPT_CANARY, PROMPT_VERSION, SYSTEM_V1 };

/** §8.5 block 4. */
export const HISTORY_MAX_PAIRS = 10;
export const HISTORY_MAX_TOKENS = 1_500;

export type CacheTtl = "5m" | "1h";

function part(text: string, cache: CacheTtl | null): TextPart {
  if (cache === null) return { type: "text", text };
  return { type: "text", text, cache_control: cache === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" } };
}

/** Block 2. */
export function systemMessage(ttl: CacheTtl): ChatMessage {
  return { role: "system", content: [part(SYSTEM_V1, ttl)] };
}

/** Block 3: the game (or general) facts, byte-stable per thread. */
export function factsMessage(facts: GameFacts | GeneralFacts): ChatMessage {
  return { role: "user", content: [part(gameFactsBlock(facts), "5m")] };
}

/** One earlier exchange of the thread, as stored. */
export type HistoryPair = {
  question: string;
  /** The verified sentences of a COMPLETE answer. */
  sentences: readonly string[];
  /** A FALLBACK answer's engine line ("19.Rxf5 Bh2+ 20.Kh1 (+2.7)"), or null for none. */
  engineLine: string | null;
  fallback: boolean;
};

/** "[engine line shown: 19.Rxf5 Bh2+ 20.Kh1 (+2.7)]" or the verified sentences joined. */
export function historyAnswer(pair: HistoryPair): string {
  if (pair.fallback) return pair.engineLine ? `[engine line shown: ${pair.engineLine}]` : "[engine line shown]";
  return pair.sentences.join(" ");
}

/**
 * Block 4: the last ≤ 10 pairs (oldest first), dropping the oldest until the block is ≤ 1,500 tokens. Questions are
 * cleaned as the turn's question is (no control characters, no tag brackets); answers are our own verified text.
 */
export function historyMessages(pairs: readonly HistoryPair[]): ChatMessage[] {
  let kept = pairs.slice(-HISTORY_MAX_PAIRS).map((p) => ({ q: questionText(p.question), a: historyAnswer(p) }));
  const tokens = (list: typeof kept) => list.reduce((n, p) => n + estimateTokens(p.q) + estimateTokens(p.a), 0);
  while (kept.length > 0 && tokens(kept) > HISTORY_MAX_TOKENS) kept = kept.slice(1);
  const out: ChatMessage[] = [];
  kept.forEach((p, i) => {
    const newest = i === kept.length - 1;
    out.push({ role: "user", content: newest ? [part(p.q, "5m")] : p.q });
    out.push({ role: "assistant", content: p.a });
  });
  return out;
}

/** Block 5 of a game thread: the turn facts and the question. */
export function turnMessage(turn: TurnFacts): ChatMessage {
  return { role: "user", content: turnFactsBlock(turn) };
}

/** Block 5 of the general thread: the asked position (if any) and the question. */
export function generalTurnMessage(input: { question: string; kind: string; whatIf?: { san: string; pvSan: string[]; evalNum: string | null; evalWords: string | null } | null }): ChatMessage {
  const q = questionText(input.question);
  const facts = { kind: "turn_facts", question: { kind: input.kind, text: q }, v: 1, ...(input.whatIf ? { whatIf: input.whatIf } : {}) };
  return { role: "user", content: `<turn_facts>\n${stableStringify(facts)}\n</turn_facts>\n<question>\n${q}\n</question>` };
}

/** One failed check, as the regenerate message names it (tokens are short and capped). */
function failureLine(f: Pick<Failure, "rule" | "token" | "reason">): string {
  const token = f.token.replace(/\s+/g, " ").slice(0, 40);
  return `${f.rule} '${token}' ${f.reason.replace(/\s+/g, " ").slice(0, 120)}`;
}

/**
 * Block 6 (D14): the mid-conversation system message after a failed draft. FIX-C: it quotes each sentence that failed
 * and why, and asks the model to LEAVE THAT CLAIM OUT (a reworded claim fails the same way), keeping what passed.
 */
export function regenerateMessage(
  failures: readonly Pick<Failure, "rule" | "token" | "reason">[],
  dropped: readonly { text: string; failures: readonly Pick<Failure, "rule" | "token" | "reason">[] }[] = [],
): ChatMessage {
  if (dropped.length === 0) {
    const lines = failures.slice(0, 6).map(failureLine).join("; ");
    return {
      role: "system",
      content: `Your previous draft failed these checks: ${lines}. Use only moves and facts from the context blocks and tool results. Rewrite the answer.`,
    };
  }
  const items = dropped
    .slice(0, 4)
    .map((d) => `"${d.text.replace(/\s+/g, " ").slice(0, 160)}" (${d.failures.slice(0, 2).map(failureLine).join("; ")})`)
    .join(" | ");
  return {
    role: "system",
    content: `These sentences of your previous draft were not true or could not be checked against the facts: ${items}. Answer again without those claims: leave them out, do not reword them. Name pieces with their squares ("the knight on f3"), give moves with their numbers as the facts write them, and use only the labelled facts (who plays each move, the evals with their positions, pins, attackers and defenders). Keep every other point.`,
  };
}

/** A sentence that is only a list marker ("1.", "2)", "-", "•"): skipped, never shown (FIX-C live run). */
export const LIST_MARKER_RE = /^\s*(?:\d{1,2}[.)]|[-*•])\s*$/;
/** A sentence that leans on the one before it ("That's the move …", "So …"): removed with a removed sentence. */
export const DEPENDENT_RE = /^\s*(?:that|this|it|its|it's|these|those|so|hence|therefore|thus|which|then)\b/i;
/** "Second, …", "Also …": a list word that only ties a sentence to the one before (round 5: stripped, not dropped). */
export const ORDINAL_RE = /^\s*(?:first(?:ly)?|second(?:ly)?|third(?:ly)?|finally|lastly|next|also)\s*,?\s+(?=\S)/i;
/**
 * A sentence after a dropped one: dropped too when it leans on it ("That …", "So …"), kept without its list word when
 * that word is all that ties it ("Second, review the late moves …" → "Review the late moves …").
 */
export function afterDropped(text: string): string | null {
  if (ORDINAL_RE.test(text)) {
    const rest = text.replace(ORDINAL_RE, "");
    return rest.charAt(0).toUpperCase() + rest.slice(1);
  }
  return DEPENDENT_RE.test(text) ? null : text;
}

/** FIX-C: a draft's sentences that failed are dropped (never shown); a draft is kept when what passed still answers. */
export const DRAFT_DROP_LIMIT = 2;
export type DraftVerdict = "accept" | "regenerate" | "fallback";
/**
 * What to do with a draft once it has ended: `shown` verified sentences, `dropped` failed ones. A first draft is kept
 * with at least 2 verified sentences, at most 1 dropped and its first sentence intact (else retracted and regenerated);
 * a second draft is kept with its first sentence intact and 2 verified sentences, or 1 and at most 1 dropped (else the
 * fallback).
 */
export function draftVerdict(shown: number, dropped: number, attempt: 1 | 2, firstDropped = false): DraftVerdict {
  if (dropped === 0) return shown > 0 ? "accept" : attempt === 1 ? "regenerate" : "fallback";
  // The first sentence usually carries the answer: a draft that lost it is not kept as it stands.
  if (attempt === 1) return shown >= 2 && dropped <= 1 && !firstDropped ? "accept" : "regenerate";
  return !firstDropped && (shown >= 2 || (shown >= 1 && dropped <= 1)) ? "accept" : "fallback";
}

export type PromptInput = {
  ttl: CacheTtl;
  facts: GameFacts | GeneralFacts;
  history: readonly HistoryPair[];
  turn: ChatMessage;
};

/** Blocks 2–5 in order (block 1, the tools, travels beside the messages). */
export function assemblePrompt(input: PromptInput): ChatMessage[] {
  return [systemMessage(input.ttl), factsMessage(input.facts), ...historyMessages(input.history), input.turn];
}

/** Cache markers in a request (≤ 4 by the providers' rules), in order, for tests and the request log. */
export function cacheMarkers(messages: readonly ChatMessage[]): CacheTtl[] {
  const out: CacheTtl[] = [];
  for (const m of messages) {
    if ((m.role === "system" || m.role === "user") && Array.isArray(m.content)) {
      for (const p of m.content) if (p.cache_control) out.push(p.cache_control.ttl === "1h" ? "1h" : "5m");
    }
  }
  return out;
}
