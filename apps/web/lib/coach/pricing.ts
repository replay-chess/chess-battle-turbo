// What a coach answer cost (phase-07 plan §8.9 "Cost of one model call", OpenRouter per interface-check §0).
//
// One formula, CT/internal/openrouter.ts `costMicroUsd`: OpenRouter's `usage.cost` (USD credits, × 1e6, rounded up)
// first; else the `COACH_MODEL_PRICES` fallback (USD per MTok: prompt, completion, cacheRead, cacheWrite) × tokens of
// the SERVED model (`response.model`, which can differ from the requested one after an OpenRouter `models[]`
// fallback); else UNKNOWN_MODEL_PRICE (CT/internal/openrouter.ts: a conservative $15/$75 per MTok) × tokens with source `unknown` (the caller reports `coach.cost_unknown`; a missing price never blocks).
//
// An answer is several calls (the draft, tool rounds, a regenerate), each priced on its own served model and rounded
// up on its own, then summed: the same total whether the calls were billed one by one or not. No fixed price table
// lives in code (the owner chooses any model).
import {
  addUsage,
  costMicroUsd,
  parsePriceTable,
  ZERO_USAGE,
  type CostSource,
  type PriceTable,
  type TokenUsage,
} from "@repo/contracts/internal/openrouter";

type Env = Readonly<Record<string, string | undefined>>;

/** One model call of an answer: its usage (OpenRouter's, or estimated after an abort) and the model that served it. */
export type PricedCall = { usage: TokenUsage; model: string };

export type AnswerCost = {
  microUsd: number;
  /** `usage` when every call carried OpenRouter's cost, `price` when any used the env table, `unknown` when any had neither. */
  source: CostSource;
  /** The calls' tokens summed (the `coach_usage_days` / `coach_messages` token columns). */
  tokens: TokenUsage;
  /** Served models with no `usage.cost` and no `COACH_MODEL_PRICES` entry (for the `coach.cost_unknown` warning). */
  unknownModels: string[];
  calls: number;
};

const SOURCE_RANK: Readonly<Record<CostSource, number>> = { usage: 0, price: 1, unknown: 2 };

/** The cost of the calls of one answer (or of one hint), each on its served model's price. */
export function answerCost(calls: readonly PricedCall[], prices: PriceTable | null): AnswerCost {
  let microUsd = 0;
  let source: CostSource = "usage";
  let tokens: TokenUsage = { ...ZERO_USAGE };
  const unknownModels: string[] = [];
  for (const call of calls) {
    const cost = costMicroUsd(call.usage, call.model, prices);
    microUsd += cost.microUsd;
    if (SOURCE_RANK[cost.source] > SOURCE_RANK[source]) source = cost.source;
    if (cost.source === "unknown" && !unknownModels.includes(call.model)) unknownModels.push(call.model);
    tokens = addUsage(tokens, call.usage);
  }
  return { microUsd, source, tokens, unknownModels, calls: calls.length };
}

/** The `coach_usage_days` / `coach_messages` token columns of an answer (OpenAI semantics: input includes cached). */
export function chargeTokens(tokens: TokenUsage): { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number } {
  return {
    inputTokens: tokens.promptTokens,
    outputTokens: tokens.completionTokens,
    cacheReadTokens: tokens.cacheReadTokens,
    cacheWriteTokens: tokens.cacheWriteTokens,
  };
}

// ── COACH_MODEL_PRICES (module scope per instance, plan §9.3) ──────────────────────────────────────────────────
let cached: { raw: string | undefined; table: PriceTable | null; error: string | null } | null = null;

/**
 * The parsed `COACH_MODEL_PRICES` (null when unset). A malformed value reads as null and is returned as `error` once,
 * so the caller can report it: the coach keeps answering with cost source `unknown` rather than failing.
 */
export function modelPrices(env: Env = process.env): { table: PriceTable | null; error: string | null } {
  const raw = env.COACH_MODEL_PRICES;
  if (cached && cached.raw === raw) return { table: cached.table, error: null };
  try {
    cached = { raw, table: parsePriceTable(raw), error: null };
    return { table: cached.table, error: null };
  } catch (err) {
    cached = { raw, table: null, error: err instanceof Error ? err.message : String(err) };
    return { table: null, error: cached.error };
  }
}

/** Tests only: forget the parsed table. */
export function resetPricesForTests(): void {
  cached = null;
}
