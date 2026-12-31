// CO-6 hint wording (phase-07 plan §8.12, §12.1): the templates at both levels and their `verified` flag, the 422s, the
// data-cache key (no member data, one key per wording), and the `coach-hint-llm` path: a verified rewording is served,
// an unverified one or a failed call falls back to the template (a failed call is never cached), the real mock
// provider end to end, and the background charge of the call (usage.cost, then COACH_MODEL_PRICES, then unknown).
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import { CoachHintResponse } from "@repo/contracts/http/coach";
import { UNKNOWN_MODEL_PRICE, ZERO_USAGE } from "@repo/contracts/internal/openrouter";
import type { Prisma } from "@repo/db";
import { setRouteDeps } from "../api/context";
import type { LlmFinal, LlmProvider, LlmRequest } from "./llm/types";

const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});

const { chargeHint, hintCacheKey, hintScope, hintVerified, serveHint } = await import("./hint.server");
const { resetPricesForTests } = await import("./pricing");
const { coachBreaker } = await import("./breaker.server");

const G01_36 = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";
const BEST = "f1f5";

/** A memoising data cache like Next's (stores only when the function resolves). */
function installCache() {
  const store = new Map<string, unknown>();
  const restore = setRouteDeps({
    dataCache: (fn, keyParts) => async () => {
      const key = keyParts.join("/");
      if (store.has(key)) return store.get(key) as Awaited<ReturnType<typeof fn>>;
      const value = await fn();
      store.set(key, value);
      return value;
    },
  });
  return { store, restore };
}

function fakeLlm(answer: (req: LlmRequest) => Partial<LlmFinal> | Error): { provider: LlmProvider; calls: LlmRequest[] } {
  const calls: LlmRequest[] = [];
  const complete = async (req: LlmRequest): Promise<LlmFinal> => {
    calls.push(req);
    const a = answer(req);
    if (a instanceof Error) throw a;
    return {
      provider: "openrouter",
      model: "vendor-a/text-model",
      requestedModel: "vendor-a/text-model",
      text: "",
      refusal: null,
      toolCalls: [],
      message: { role: "assistant", content: "" },
      stop: "end_turn",
      nativeFinishReason: "stop",
      refusalCategory: null,
      usage: { ...ZERO_USAGE, promptTokens: 200, completionTokens: 20, costUsd: 0.00012, estimated: false },
      cost: { microUsd: 120, source: "usage" },
      capabilityFallbacks: [],
      attempts: 1,
      generationId: "gen-1",
      firstTokenMs: 100,
      latencyMs: 300,
      ...a,
    };
  };
  return { provider: { name: "openrouter", stream: () => { throw new Error("not used"); }, complete }, calls };
}

let cache: ReturnType<typeof installCache>;
beforeEach(() => {
  cache = installCache();
});
afterEach(() => cache.restore());

describe("templates", () => {
  it("level 1 and level 2 for the G-01 position, verified, highlighted", async () => {
    const one = await serveHint({ fen: G01_36, level: 1, bestUci: BEST, pv: [] }, { llm: false });
    assert.deepEqual(CoachHintResponse.parse(one.response), { text: "Look at your rook on f1.", verified: true, highlight: ["f1"] });
    const two = await serveHint({ fen: G01_36, level: 2, bestUci: BEST, pv: [BEST, "g3h2"] }, { llm: false });
    assert.deepEqual(two.response, { text: "Rxf5 wins the loose bishop on f5.", verified: true, highlight: ["f1", "f5"] });
    assert.equal(two.source, "template");
    assert.equal(two.call, null);
  });

  it("the second request is answered by the data cache", async () => {
    const input = { fen: G01_36, level: 2 as const, bestUci: BEST, pv: [] };
    assert.equal((await serveHint(input, { llm: false })).cached, false);
    assert.equal((await serveHint(input, { llm: false })).cached, true);
  });

  it("422 illegal_position for a bad FEN, 422 illegal_moves for a best move that is not legal", async () => {
    await assert.rejects(serveHint({ fen: "not a fen", level: 1, bestUci: "e2e4", pv: [] }, { llm: false }), (e: { code?: string; status?: number }) => e.code === "illegal_position" && e.status === 422);
    await assert.rejects(serveHint({ fen: G01_36, level: 2, bestUci: "f1f7", pv: [] }, { llm: false }), (e: { code?: string }) => e.code === "illegal_moves");
  });

  it("the cache key carries no member data and differs per wording, level and version input", () => {
    const k = hintCacheKey({ fen: G01_36, bestUci: BEST, level: 2 }, "template");
    assert.match(k, /^[0-9a-f]{40}$/);
    assert.notEqual(k, hintCacheKey({ fen: G01_36, bestUci: BEST, level: 2 }, "llm"));
    assert.notEqual(k, hintCacheKey({ fen: G01_36, bestUci: BEST, level: 1 }, "template"));
  });

  it("the verifier rejects a wrong claim about the position", () => {
    const scope = hintScope(G01_36, BEST);
    assert.equal(hintVerified("Rxf5 wins the loose bishop on f5.", scope), true);
    assert.equal(hintVerified("Rxf5 wins the queen on c7.", scope), false);
    assert.equal(hintVerified("Rxf7 is mate.", scope), false);
  });
});

describe("coach-hint-llm wording", () => {
  const input = { fen: G01_36, level: 2 as const, bestUci: BEST, pv: [BEST] };

  it("a verified rewording is served as `llm` (structured output, the text model, the template as the mock answer)", async () => {
    const llm = fakeLlm(() => ({ text: JSON.stringify({ text: "Take the loose bishop on f5 with Rxf5." }) }));
    const out = await serveHint(input, { llm: true, deps: { llm: async () => llm.provider } });
    assert.deepEqual(out.response, { text: "Take the loose bishop on f5 with Rxf5.", verified: true, highlight: ["f1", "f5"] });
    assert.equal(out.source, "llm");
    assert.equal(llm.calls[0]!.purpose, "text");
    assert.equal(llm.calls[0]!.responseFormat?.name, "coach_hint");
    assert.deepEqual(llm.calls[0]!.hints?.json, { text: "Rxf5 wins the loose bishop on f5." });
    assert.equal(out.call?.model, "vendor-a/text-model");
    const again = await serveHint(input, { llm: true, deps: { llm: async () => llm.provider } });
    assert.equal(again.cached, true);
    assert.equal(llm.calls.length, 1, "cached under the llm key");
  });

  it("an unverified rewording, a bad JSON answer or a refusal → the template", async () => {
    for (const answer of [
      { text: JSON.stringify({ text: "Rxf5 wins the queen." }) },
      { text: "Rxf5, obviously" },
      { text: "", stop: "refusal" as const },
    ]) {
      cache.store.clear();
      const llm = fakeLlm(() => answer);
      const out = await serveHint(input, { llm: true, deps: { llm: async () => llm.provider } });
      assert.equal(out.source, "template");
      assert.equal(out.response.text, "Rxf5 wins the loose bishop on f5.");
      assert.ok(out.call, "the call is still charged");
    }
  });

  it("a failed call serves the template uncached under the llm key (the next request tries again)", async () => {
    const llm = fakeLlm(() => new Error("503 no provider"));
    const out = await serveHint(input, { llm: true, deps: { llm: async () => llm.provider } });
    assert.equal(out.source, "template");
    assert.equal(out.call, null);
    assert.ok(![...cache.store.keys()].some((k) => k.includes(hintCacheKey(input, "llm"))));
    await serveHint(input, { llm: true, deps: { llm: async () => llm.provider } });
    assert.equal(llm.calls.length, 2);
  });

  it("level 1 never calls the model", async () => {
    const llm = fakeLlm(() => ({ text: "{}" }));
    const out = await serveHint({ ...input, level: 1 }, { llm: true, deps: { llm: async () => llm.provider } });
    assert.equal(out.source, "template");
    assert.equal(llm.calls.length, 0);
  });

  it("the real mock provider (COACH_LLM_PROVIDER=mock) answers through the default deps", async () => {
    const prev = process.env.COACH_LLM_PROVIDER;
    process.env.COACH_LLM_PROVIDER = "mock";
    try {
      const out = await serveHint(input, { llm: true });
      assert.equal(out.source, "llm");
      assert.equal(out.response.text, "Rxf5 wins the loose bishop on f5.");
      assert.equal(out.response.verified, true);
      assert.ok(out.call);
    } finally {
      if (prev === undefined) delete process.env.COACH_LLM_PROVIDER;
      else process.env.COACH_LLM_PROVIDER = prev;
    }
  });
});

describe("chargeHint", () => {
  const viewer = { id: 42n, user: { timeZone: "Asia/Kolkata" } } as Parameters<typeof chargeHint>[0];
  const NOW = new Date("2026-11-18T20:00:00Z");
  afterEach(() => {
    resetPricesForTests();
    delete process.env.COACH_MODEL_PRICES;
    coachBreaker.reset();
  });

  it("usage.cost → the member's local day (bgCost) and the UTC spend day, one transaction", async () => {
    const runs: Prisma.Sql[][] = [];
    const cost = await chargeHint(viewer, { usage: { ...ZERO_USAGE, promptTokens: 200, completionTokens: 20, costUsd: 0.00012 }, model: "vendor-a/text-model" }, NOW, {
      run: async (s) => runs.push(s),
    });
    assert.deepEqual([cost.microUsd, cost.source], [120, "usage"]);
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0]![0]!.values, [42n, "2026-11-19", 120]);
    assert.deepEqual(runs[0]![1]!.values, ["2026-11-18", 120]);
  });

  it("no usage.cost: COACH_MODEL_PRICES; neither: the conservative price is charged (cost unknown, never free)", async () => {
    process.env.COACH_MODEL_PRICES = JSON.stringify({ "vendor-a/text-model": { prompt: 1, completion: 4 } });
    const runs: unknown[] = [];
    const priced = await chargeHint(viewer, { usage: { ...ZERO_USAGE, promptTokens: 200, completionTokens: 20 }, model: "vendor-a/text-model" }, NOW, { run: async (s) => runs.push(s) });
    assert.deepEqual([priced.microUsd, priced.source], [280, "price"]);
    const unknown = await chargeHint(viewer, { usage: { ...ZERO_USAGE, promptTokens: 200 }, model: "vendor-z/unpriced" }, NOW, { run: async (s) => runs.push(s) });
    assert.deepEqual([unknown.microUsd, unknown.source], [200 * UNKNOWN_MODEL_PRICE.prompt, "unknown"]);
    assert.equal(runs.length, 2);
  });
});
