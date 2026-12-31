// The coach prompt (phase-07 plan §8.5, D14, D15, D21; coach catalogue, PROMPT_VERSION 7). Blocks, in order:
//
//   1 system       SYSTEM_V1 (prompts/system-v1.ts: the catalogue contract), cache breakpoint 1, ttl COACH_SYSTEM_CACHE_TTL
//   2 user         <game_claims>: the game's claims (ids g1 …), or the general thread's (recent games, the profile, the
//                  bank): the same bytes for every question of a thread, cache breakpoint 2 (5 min)
//   3 history      ≤ 10 earlier exchanges: the member's question, and as the coach's turn the KEYS of the claims that
//                  were shown ({"shown": ["move.36.grade", …]}), never prose, so an error cannot spread through the
//                  thread; ≤ 1,500 tokens with the oldest dropped; the newest question carries cache breakpoint 3
//   4 user         <claims>: this turn's claims (ids t1 …) with a one-line context, then the question (no cache marker)
//   5 system       (the regenerate only) what was wrong with the first answer: unknown ids, refused connectives
//
// The model answers with JSON (`ANSWER_JSON_SCHEMA`); no tools (every fact is in the catalogue, the what-if is run by
// the server before the call). Nothing in blocks 1–2 depends on the clock, randomness or the member's name (D15).
import type { Catalogue, Claim } from "@repo/chess-analysis/coach/claims";
import type { ItemProblem } from "@repo/chess-analysis/coach/answer";
import { estimateTokens, questionText } from "@repo/chess-analysis/coach/prompt-blocks";
import type { ChatMessage, TextPart } from "@repo/contracts/internal/openrouter";
import { PROMPT_CANARY, PROMPT_VERSION, SYSTEM_V1 } from "./prompts/system-v1";

export { PROMPT_CANARY, PROMPT_VERSION, SYSTEM_V1 };

/** §8.5 block 3. */
export const HISTORY_MAX_PAIRS = 10;
export const HISTORY_MAX_TOKENS = 1_500;

export type CacheTtl = "5m" | "1h";

function part(text: string, cache: CacheTtl | null): TextPart {
  if (cache === null) return { type: "text", text };
  return { type: "text", text, cache_control: cache === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" } };
}

/** Block 1. */
export function systemMessage(ttl: CacheTtl): ChatMessage {
  return { role: "system", content: [part(SYSTEM_V1, ttl)] };
}

/** One claim as the model reads it: "t7 [engine_choice] The engine preferred 9.e5 to 9.Bxa6." */
export function claimLine(c: Pick<Claim, "id" | "kind" | "text">): string {
  return `${c.id} [${c.kind}] ${c.text}`;
}

/** Block 2: the game (or general) claims, byte-stable per thread. */
export function gameClaimsMessage(catalogue: Catalogue, context: string | null): ChatMessage {
  const lines = catalogue.claims.filter((c) => c.group === "game").map(claimLine);
  const head = context ? `${context}\n` : "";
  return { role: "user", content: [part(`<game_claims>\n${head}${lines.join("\n") || "(none)"}\n</game_claims>`, "5m")] };
}

/** Block 4: this turn's claims, what the server already says (Round 7: the routed question's direct answer), the question. */
export function turnMessage(catalogue: Catalogue, question: string, context: string | null, said: readonly string[] = []): ChatMessage {
  const lines = catalogue.claims.filter((c) => c.group === "turn").map(claimLine);
  const head = context ? `${context}\n` : "";
  const ids = said.map((k) => catalogue.claims.find((c) => c.key === k)?.id).filter((x): x is string => !!x);
  const saidBlock = ids.length > 0 ? `<said>\n${ids.join(" ")}\n</said>\n` : "";
  return { role: "user", content: `<claims>\n${head}${lines.join("\n")}\n</claims>\n${saidBlock}<question>\n${questionText(question)}\n</question>` };
}

/** One earlier exchange of the thread, as stored: the question and the keys of the claims shown. */
export type HistoryPair = {
  question: string;
  keys: readonly string[];
};

/** The coach's turn in the history: the keys shown, as JSON (never the sentences). */
export function historyAnswer(pair: HistoryPair): string {
  return JSON.stringify({ shown: pair.keys.slice(0, 24) });
}

/**
 * Block 3: the last ≤ 10 pairs (oldest first), dropping the oldest until the block is ≤ 1,500 tokens. Questions are
 * cleaned as the turn's question is (no control characters, no tag brackets).
 */
export function historyMessages(pairs: readonly HistoryPair[]): ChatMessage[] {
  let kept = pairs
    .filter((p) => p.keys.length > 0)
    .slice(-HISTORY_MAX_PAIRS)
    .map((p) => ({ q: questionText(p.question), a: historyAnswer(p) }));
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

/**
 * Block 5 (D14): after a first answer with nothing usable. It names what was wrong (ids that are not in the lists,
 * connectives with chess words) and asks again in the contract's terms; it never quotes chess text.
 */
export function regenerateMessage(problems: readonly ItemProblem[]): ChatMessage {
  const counts = new Map<string, number>();
  for (const p of problems) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
  const said = [...counts.entries()].map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`).join(", ");
  const unknown = problems
    .filter((p) => p.kind === "unknown_claim")
    .map((p) => p.detail.replace(/[^\w.-]/g, "").slice(0, 12))
    .slice(0, 6);
  return {
    role: "system",
    content:
      `Your previous answer had no item that could be shown${said ? ` (${said}${unknown.length ? `: ${unknown.join(", ")}` : ""})` : ""}. ` +
      `Answer again as {"items": [...]}: cite only ids listed in <game_claims> and <claims>, keep every "say" to plain connecting words with no chess in them, ` +
      `and if no claim answers the question, cite the claim that says you can't tell.`,
  };
}

export type PromptInput = {
  ttl: CacheTtl;
  catalogue: Catalogue;
  /** The one-line context of the game block ("You are White in this game."), byte-stable per thread. */
  gameContext: string | null;
  /** The one-line context of the turn ("The board shows the position before 19.Qd2 …"). */
  turnContext: string | null;
  history: readonly HistoryPair[];
  question: string;
  /** The claim keys the server says itself for this question (route.ts), in order. */
  said?: readonly string[];
};

/** Blocks 1–4 in order. */
export function assemblePrompt(input: PromptInput): ChatMessage[] {
  return [
    systemMessage(input.ttl),
    gameClaimsMessage(input.catalogue, input.gameContext),
    ...historyMessages(input.history),
    turnMessage(input.catalogue, input.question, input.turnContext, input.said ?? []),
  ];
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
