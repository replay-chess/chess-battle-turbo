// What an answer cost (phase-07 plan §8.9, §12.1 `pricing.test.ts`, OpenRouter per interface-check §0): OpenRouter's
// `usage.cost` first, the COACH_MODEL_PRICES fallback (hand-computed values) second, 0 with source `unknown` last;
// cache reads and writes at their own prices; each call priced on its SERVED model (an OpenRouter `models[]` fallback
// is priced as the model that answered); rounding up per call. No real model id appears here (vendor-a/… names).
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { toTokenUsage, UNKNOWN_MODEL_PRICE, ZERO_USAGE, type PriceTable, type TokenUsage } from "@repo/contracts/internal/openrouter";
import { answerCost, chargeTokens, modelPrices, resetPricesForTests } from "./pricing";

const PRIMARY = "vendor-a/chat-model";
const FALLBACK = "vendor-b/backup-model";
const PRICES: PriceTable = {
  [PRIMARY]: { prompt: 3, completion: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  [FALLBACK]: { prompt: 1, completion: 5 },
};
const usage = (u: Partial<TokenUsage>): TokenUsage => ({ ...ZERO_USAGE, ...u });

describe("answerCost", () => {
  it("OpenRouter's usage.cost wins over the price table (USD → µUSD, rounded up)", () => {
    const u = toTokenUsage({ prompt_tokens: 5000, completion_tokens: 300, total_tokens: 5300, cost: 0.0123451 });
    const c = answerCost([{ usage: u, model: PRIMARY }], PRICES);
    assert.equal(c.source, "usage");
    assert.equal(c.microUsd, 12346);
  });

  it("the price fallback: uncached prompt, cache reads, cache writes and completion at their own prices", () => {
    // 5000 prompt = 1000 uncached + 3500 read + 500 written; 300 completion.
    // 1000·3 + 3500·0.3 + 500·3.75 + 300·15 = 3000 + 1050 + 1875 + 4500 = 10 425 µUSD.
    const c = answerCost([{ usage: usage({ promptTokens: 5000, cacheReadTokens: 3500, cacheWriteTokens: 500, completionTokens: 300 }), model: PRIMARY }], PRICES);
    assert.equal(c.source, "price");
    assert.equal(c.microUsd, 10_425);
  });

  it("a model without cache prices reads and writes cache at the prompt price", () => {
    const c = answerCost([{ usage: usage({ promptTokens: 2000, cacheReadTokens: 1000, completionTokens: 100 }), model: FALLBACK }], PRICES);
    assert.equal(c.microUsd, 2000 * 1 + 100 * 5);
  });

  it("each call on its served model: the fallback model's call at its own price, then summed", () => {
    const calls = [
      { usage: usage({ promptTokens: 4000, completionTokens: 0, costUsd: 0.002 }), model: PRIMARY },
      { usage: usage({ promptTokens: 1000, completionTokens: 200 }), model: FALLBACK },
      { usage: usage({ promptTokens: 1000, completionTokens: 200 }), model: `${PRIMARY}:floor` },
    ];
    const c = answerCost(calls, PRICES);
    assert.equal(c.microUsd, 2000 + (1000 * 1 + 200 * 5) + (1000 * 3 + 200 * 15));
    assert.equal(c.source, "price");
    assert.equal(c.calls, 3);
    assert.deepEqual(chargeTokens(c.tokens), { inputTokens: 6000, outputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0 });
  });

  it("rounds up per call", () => {
    const c = answerCost(
      [
        { usage: usage({ promptTokens: 1, costUsd: 0.0000001 }), model: PRIMARY },
        { usage: usage({ promptTokens: 1, costUsd: 0.0000001 }), model: PRIMARY },
      ],
      PRICES,
    );
    assert.equal(c.microUsd, 2);
  });

  it("no usage.cost and no price: the conservative price (never free), source unknown, the model named (never blocks)", () => {
    const c = answerCost([{ usage: usage({ promptTokens: 1000, completionTokens: 50 }), model: "vendor-c/unpriced" }], PRICES);
    assert.equal(c.microUsd, 1000 * UNKNOWN_MODEL_PRICE.prompt + 50 * UNKNOWN_MODEL_PRICE.completion);
    assert.equal(c.source, "unknown");
    assert.deepEqual(c.unknownModels, ["vendor-c/unpriced"]);
    assert.equal(answerCost([{ usage: usage({ promptTokens: 1 }), model: PRIMARY }], null).source, "unknown");
  });

  it("no calls: zero", () => {
    const c = answerCost([], PRICES);
    assert.deepEqual([c.microUsd, c.source, c.calls], [0, "usage", 0]);
  });
});

describe("COACH_MODEL_PRICES", () => {
  afterEach(() => resetPricesForTests());

  it("parses the env table once and re-parses when it changes", () => {
    const env = { COACH_MODEL_PRICES: JSON.stringify(PRICES) };
    const first = modelPrices(env);
    assert.equal(first.error, null);
    assert.deepEqual(first.table, PRICES);
    assert.equal(modelPrices(env).table, first.table, "cached at module scope");
    assert.equal(modelPrices({}).table, null);
  });

  it("a malformed table reads as null with the error (the coach answers with cost source unknown)", () => {
    const bad = modelPrices({ COACH_MODEL_PRICES: "{not json" });
    assert.equal(bad.table, null);
    assert.match(bad.error ?? "", /COACH_MODEL_PRICES is not valid JSON/);
    const negative = modelPrices({ COACH_MODEL_PRICES: JSON.stringify({ [PRIMARY]: { prompt: -1, completion: 1 } }) });
    assert.equal(negative.table, null);
    assert.match(negative.error ?? "", /COACH_MODEL_PRICES is invalid/);
  });
});
