// The worker's REVIEW_TEXT client against the local OpenRouter fake (apps/web/e2e/mocks/openrouter-server.ts, the same
// recorded-shape fixtures the web client is tested on): structured output → zod value; the capability fallback (no
// structured output → JSON in a fence, parsed); usage with and without cost; 429 / 402 / 503 / a 200 carrying an
// error; refusal and moderation; max_tokens; schema mismatch. Model names are local placeholders.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import { CapabilityMap } from "@repo/contracts/internal/openrouter";
import { z } from "zod";
import { createOpenRouterTextClient, LlmError, responseSchema, type WorkerOpenRouterSettings } from "./openrouter";

// The fake lives with the web's e2e mocks; it is loaded by path so this package does not type-check the web's files.
type FakeModule = { createOpenRouterFake: () => { server: Server } };
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = pathToFileURL(path.resolve(HERE, "../../../web/e2e/mocks/openrouter-server.ts")).href;

const TEXT = "local-fake/text-a";
const BACKUP = "local-fake/text-b";

const ReviewText = z.object({
  summary: z.array(z.string()).min(2).max(4),
  moments: z.array(z.object({ ply: z.number().int(), ask: z.string(), why: z.array(z.string()).min(1).max(3) })),
});
const ANSWER = {
  summary: ["You were better after the opening.", "The game turned on move 19."],
  moments: [{ ply: 36, ask: "Why was 19.Qd2 a miss?", why: ["Qd2 doesn’t lose anything by itself, but it lets Rxf5 pass."] }],
};

let server: Server;
let base = "";
async function ctl(pathname: string, body?: unknown) {
  const res = await fetch(`${base}${pathname}`, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return res.json() as Promise<{ requests: { body: Record<string, unknown> }[] }>;
}

before(async () => {
  const mod = (await import(FAKE)) as FakeModule;
  server = mod.createOpenRouterFake().server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(async () => {
  await ctl("/__mock/reset", {});
});

function client(over: Partial<WorkerOpenRouterSettings> = {}) {
  const sleeps: number[] = [];
  const caps = new CapabilityMap();
  const llm = createOpenRouterTextClient(
    { apiKey: "sk-or-test-placeholder", baseUrl: `${base}/api/v1`, textModel: TEXT, textFallbackModels: [], providerPrefs: null, prices: null, promptCache: true, effort: "low", timeoutMs: 10_000, ...over },
    { capabilities: caps, sleep: async (ms) => void sleeps.push(ms) },
  );
  return { llm, sleeps, caps };
}

const req = (over: Partial<Parameters<ReturnType<typeof client>["llm"]["completeJson"]>[0]> = {}) => ({
  system: "You write a short review of a club player's own game. Use only the facts.",
  messages: [{ role: "user" as const, content: '{"facts":"G-01"}' }],
  schema: ReviewText,
  schemaName: "review_text",
  ...over,
});

describe("worker OpenRouter client", () => {
  it("structured output → the zod value; the body carries response_format, a cached system part, require_parameters", async () => {
    await ctl("/__mock/scenario", { name: "json-structured", content: JSON.stringify(ANSWER) });
    await ctl("/__mock/model", { model: TEXT, price: { prompt: 0.1, completion: 0.5 } });
    const result = await client().llm.completeJson(req());
    assert.equal(result.outcome, "ok");
    assert.deepEqual(result.value, ANSWER);
    assert.deepEqual([result.model, result.usage.promptTokens, result.usage.completionTokens, result.usage.cacheReadTokens], [TEXT, 1502, 310, 1024]);
    // usage.cost = (1502 × 0.1 + 310 × 0.5) / 1e6 USD = 305.2 µUSD → 306 rounded up
    assert.deepEqual(result.cost, { microUsd: 306, source: "usage" });
    const sent = (await ctl("/__mock/state")).requests[0]!.body;
    assert.equal(sent.stream, false);
    assert.equal(sent.max_tokens, 2000);
    const rf = sent.response_format as { type: string; json_schema: { name: string; strict: boolean; schema: { additionalProperties: boolean } } };
    assert.deepEqual([rf.type, rf.json_schema.name, rf.json_schema.strict, rf.json_schema.schema.additionalProperties], ["json_schema", "review_text", true, false]);
    assert.deepEqual(sent.provider, { data_collection: "deny", require_parameters: true }, "no retention of the member's game text by default");
    assert.ok(JSON.stringify(sent.messages).includes('"cache_control":{"type":"ephemeral"}'));
    assert.ok(!JSON.stringify(sent).includes('"mock"'));
  });

  it("no structured output on the model: retried once with a JSON-only instruction; the fenced JSON is parsed and validated", async () => {
    await ctl("/__mock/model", { model: TEXT, noStructured: true, omitCost: true });
    await ctl("/__mock/scenario", { name: "json-fenced", content: JSON.stringify(ANSWER), match: "G-01" });
    const { llm, caps } = client({ prices: { [TEXT]: { prompt: 0.1, completion: 0.5 } } });
    const result = await llm.completeJson(req());
    assert.equal(result.outcome, "ok");
    assert.deepEqual(result.value, ANSWER);
    assert.deepEqual([result.capabilityFallbacks, result.attempts], [["structured_output"], 2]);
    assert.equal(result.cost.source, "price");
    assert.equal(caps.isOff(TEXT, "structured_output"), true);
    const bodies = (await ctl("/__mock/state")).requests.map((r) => r.body);
    assert.ok(bodies[0]!.response_format && !bodies[1]!.response_format);
    assert.match(JSON.stringify(bodies[1]!.messages), /Reply with one JSON object only/);
  });

  it("an answer that fails the schema is an outcome with issues, not an error", async () => {
    await ctl("/__mock/scenario", { name: "json-structured", content: JSON.stringify({ summary: ["only one"], moments: [] }) });
    const result = await client().llm.completeJson(req());
    assert.equal(result.outcome, "schema_mismatch");
    assert.ok(result.issues.some((i) => i.startsWith("summary")));
  });

  it("refusal and a moderation 403 → outcome refusal; max_tokens → outcome max_tokens", async () => {
    await ctl("/__mock/scenario", { name: "refusal" });
    assert.equal((await client().llm.completeJson(req())).outcome, "refusal");
    await ctl("/__mock/scenario", { name: "http-403-moderation" });
    const mod = await client().llm.completeJson(req());
    assert.deepEqual([mod.outcome, mod.refusalCategory], ["refusal", "moderation"]);
    // FIX-C round 6: an answer cut at max_tokens gets ONE retry with a doubled budget; cut twice → outcome max_tokens.
    await ctl("/__mock/scenario", { name: "max-tokens", times: 2 });
    const cut = await client().llm.completeJson(req());
    assert.deepEqual([cut.outcome, cut.budgetRetry, cut.attempts], ["max_tokens", true, 2]);
  });

  it("429 (Retry-After 1 s), 503 and a 200 carrying only an error are retried; 402 is not", async () => {
    await ctl("/__mock/scenario", { name: "http-429" });
    await ctl("/__mock/scenario", { name: "http-503" });
    await ctl("/__mock/scenario", { name: "json-structured", content: JSON.stringify(ANSWER) });
    const a = client();
    assert.equal((await a.llm.completeJson(req())).outcome, "ok");
    assert.deepEqual(a.sleeps, [1_000, 900]);
    await ctl("/__mock/scenario", { name: "nonstream-error-200", times: 3 });
    const b = client();
    await assert.rejects(b.llm.completeJson(req()), (e: unknown) => e instanceof LlmError && e.kind === "upstream" && e.attempts === 3);
    await ctl("/__mock/scenario", { name: "http-402" });
    const c = client();
    await assert.rejects(c.llm.completeJson(req()), (e: unknown) => e instanceof LlmError && e.kind === "credits");
    assert.deepEqual(c.sleeps, []);
  });

  it("fallback models: the served model is reported", async () => {
    await ctl("/__mock/model", { model: TEXT, down: true });
    const result = await client({ textFallbackModels: [BACKUP] }).llm.completeJson(req({ schema: z.object({}).loose(), schemaName: "anything" }));
    assert.equal(result.model, BACKUP);
    assert.equal(result.requestedModel, TEXT);
  });

  it("responseSchema: strict only when every property is required", () => {
    assert.equal(responseSchema(ReviewText).strict, true);
    assert.equal(responseSchema(ReviewText.extend({ bestDecision: z.string().optional() })).strict, false);
  });

  it("an aborted request fails at once", async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(client().llm.completeJson(req({ signal: controller.signal })), LlmError);
  });
});

// FIX-C D: explicit reasoning effort, the per-model effort fallback and the empty-answer retry. A scripted fetch (no
// fake server): each reply is chosen from the request body, which is recorded.
describe("worker OpenRouter client: reasoning effort (FIX-C D)", () => {
  const A = "test/model-a";
  type Body = { reasoning?: { effort?: string }; model?: string };
  const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
  const answer = (content: string, finish = "stop", usage = { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 0 } }) =>
    json(200, { id: "gen-1", model: A, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finish, native_finish_reason: finish }], usage });
  const reasoningOnly = () => answer("", "length", { prompt_tokens: 100, completion_tokens: 2000, completion_tokens_details: { reasoning_tokens: 2000 } });

  function scripted(reply: (body: Body, n: number) => Response, over: Partial<WorkerOpenRouterSettings> = {}, caps = new CapabilityMap()) {
    const bodies: Body[] = [];
    const llm = createOpenRouterTextClient(
      { apiKey: "sk-or-test-placeholder", baseUrl: "http://127.0.0.1:9/api/v1", textModel: A, textFallbackModels: [], providerPrefs: null, prices: { [A]: { prompt: 1, completion: 1 } }, promptCache: true, effort: "low", timeoutMs: 5_000, ...over },
      {
        capabilities: caps,
        sleep: async () => undefined,
        fetch: (async (_url: string, init: RequestInit) => {
          const body = JSON.parse(String(init.body)) as Body;
          bodies.push(body);
          return reply(body, bodies.length);
        }) as typeof fetch,
      },
    );
    return { llm, bodies, caps };
  }

  it("every request carries reasoning.effort = COACH_TEXT_EFFORT", async () => {
    const { llm, bodies } = scripted(() => answer(JSON.stringify(ANSWER)), { effort: "minimal" });
    const result = await llm.completeJson(req());
    assert.equal(result.outcome, "ok");
    assert.deepEqual(bodies[0]!.reasoning, { effort: "minimal" });
    assert.deepEqual([result.requestedEffort, result.effort, result.effortFallbacks, result.emptyRetry, result.emptyReason], ["minimal", "minimal", [], false, null]);
  });

  it("a 400 on effort none → minimal → low; remembered: the next request of the process goes straight to low", async () => {
    const rejects = new Set(["none", "minimal"]);
    const reply = (b: Body) =>
      rejects.has(b.reasoning?.effort ?? "")
        ? json(400, { error: { code: 400, message: `reasoning.effort "${b.reasoning?.effort}" is not supported by this model` } })
        : answer(JSON.stringify(ANSWER));
    const { llm, bodies, caps } = scripted(reply, { effort: "none" });
    const first = await llm.completeJson(req());
    assert.equal(first.outcome, "ok");
    assert.deepEqual(bodies.map((b) => b.reasoning?.effort), ["none", "minimal", "low"]);
    assert.equal(first.effort, "low");
    assert.deepEqual(first.effortFallbacks?.map((f) => [f.from, f.to, f.reason]), [["none", "minimal", "rejected"], ["minimal", "low", "rejected"]]);
    assert.deepEqual(caps.effortSnapshot()[A], { rejected: ["none", "minimal"], accepted: ["low"] });
    const second = await llm.completeJson(req());
    assert.deepEqual(bodies.slice(3).map((b) => b.reasoning?.effort), ["low"]);
    assert.deepEqual(second.effortFallbacks, [{ from: "none", to: "low", reason: "remembered" }]);
  });

  it("a bare 400 (no word about the effort) on an unconfirmed value: one step up; remembered once it answers", async () => {
    const { llm, bodies, caps } = scripted((b) => (b.reasoning?.effort === "none" ? json(400, { error: { code: 400, message: "Provider returned error" } }) : answer(JSON.stringify(ANSWER))), { effort: "none" });
    const result = await llm.completeJson(req());
    assert.equal(result.outcome, "ok");
    assert.deepEqual(bodies.map((b) => b.reasoning?.effort), ["none", "minimal"]);
    assert.equal(caps.isEffortRejected([A], "none"), true);
  });

  it("reasoning unsupported by the model → the parameter is dropped (capability fallback) and remembered", async () => {
    const { llm, bodies, caps } = scripted((b) => (b.reasoning ? json(400, { error: { code: 400, message: "Reasoning is not supported for this model" } }) : answer(JSON.stringify(ANSWER))));
    const result = await llm.completeJson(req());
    assert.equal(result.outcome, "ok");
    assert.deepEqual(bodies.map((b) => Boolean(b.reasoning)), [true, false]);
    assert.deepEqual([result.capabilityFallbacks, result.effort], [["reasoning"], null]);
    assert.equal(caps.isOff(A, "reasoning"), true);
  });

  it("FIX-C round 6: max_tokens with no content → ONE retry with the budget doubled (no step to an effort the model may reject); paid usage summed", async () => {
    const ok = scripted((_b, n) => (n === 1 ? reasoningOnly() : answer(JSON.stringify(ANSWER))));
    const fixed = await ok.llm.completeJson(req());
    assert.equal(fixed.outcome, "ok");
    assert.deepEqual(ok.bodies.map((b) => [b.reasoning?.effort, (b as { max_tokens?: number }).max_tokens]), [["low", 2000], ["low", 4000]]);
    assert.deepEqual([fixed.budgetRetry, fixed.emptyRetry, fixed.emptyReason, fixed.effort], [true, true, null, "low"]);
    assert.deepEqual([fixed.usage.promptTokens, fixed.usage.completionTokens, fixed.usage.reasoningTokens], [200, 2020, 2000], "both calls are paid");
    assert.deepEqual(fixed.cost, { microUsd: 200 + 2020, source: "price" });

    // A lower value the model is KNOWN to accept is tried first.
    const caps = new CapabilityMap();
    caps.markEffortAccepted(A, "minimal");
    const lower = scripted((_b, n) => (n === 1 ? reasoningOnly() : answer(JSON.stringify(ANSWER))), {}, caps);
    const viaLower = await lower.llm.completeJson(req());
    assert.deepEqual([lower.bodies.map((b) => b.reasoning?.effort), viaLower.outcome], [["low", "minimal"], "ok"]);

    const empty = scripted(() => reasoningOnly());
    const gaveUp = await empty.llm.completeJson(req());
    assert.equal(empty.bodies.length, 2, "exactly one retry");
    assert.deepEqual([gaveUp.outcome, gaveUp.emptyReason, gaveUp.attempts], ["max_tokens", "max_tokens_no_content", 2]);

    // JSON cut short at the limit (run 4's first call) is retried with the doubled budget too.
    const cut = scripted((_b, n) => (n === 1 ? answer('{"summary":["You were', "length") : answer(JSON.stringify(ANSWER))));
    const whole = await cut.llm.completeJson(req());
    assert.deepEqual([cut.bodies.length, whole.outcome, whole.budgetRetry], [2, "ok", true]);
  });

  it("FIX-C round 6: a reasoning budget (COACH_TEXT_REASONING_TOKENS) → reasoning.max_tokens, max_tokens = answer + budget, never an effort the model may reject", async () => {
    const glm = (b: Body) =>
      b.reasoning?.effort === "none" || b.reasoning?.effort === "minimal" || (b.reasoning as { enabled?: boolean } | undefined)?.enabled === false
        ? json(400, { error: { code: 400, message: "Reasoning is mandatory for this endpoint and cannot be disabled." } })
        : answer(JSON.stringify(ANSWER));
    const { llm, bodies } = scripted(glm, { reasoningTokens: 2000 });
    const r = await llm.completeJson({ ...req(), maxTokens: 2000 });
    assert.equal(r.outcome, "ok");
    assert.deepEqual(bodies.map((b) => [b.reasoning, (b as { max_tokens?: number }).max_tokens]), [[{ max_tokens: 2000 }, 4000]]);
    assert.deepEqual([r.reasoningBudget, r.maxTokensSent, r.budgetRetry], [2000, 4000, false]);

    // Run 4: all of the first budget went to reasoning; the retry doubles the whole budget, the cap unchanged.
    const twice = scripted((_b, n) => (n === 1 ? reasoningOnly() : answer(JSON.stringify(ANSWER))), { reasoningTokens: 2000 });
    const fixed = await twice.llm.completeJson({ ...req(), maxTokens: 2000 });
    assert.deepEqual(twice.bodies.map((b) => [b.reasoning, (b as { max_tokens?: number }).max_tokens]), [[{ max_tokens: 2000 }, 4000], [{ max_tokens: 2000 }, 8000]]);
    assert.equal(fixed.outcome, "ok");

    // A provider that rejects reasoning.max_tokens: the effort form, the budget kept in max_tokens.
    const noCap = scripted((b) => ((b.reasoning as { max_tokens?: number } | undefined)?.max_tokens ? json(400, { error: { code: 400, message: "reasoning.max_tokens is not supported" } }) : answer(JSON.stringify(ANSWER))), { reasoningTokens: 2000 });
    const viaEffort = await noCap.llm.completeJson({ ...req(), maxTokens: 2000 });
    assert.deepEqual(noCap.bodies.map((b) => [b.reasoning, (b as { max_tokens?: number }).max_tokens]), [[{ max_tokens: 2000 }, 4000], [{ effort: "low" }, 4000]]);
    assert.equal(viaEffort.outcome, "ok");
  });

  it("the lowered retry failing before any answer: the empty first answer stands (paid), no error", async () => {
    const { llm, bodies } = scripted((_b, n) => (n === 1 ? reasoningOnly() : json(401, { error: { code: 401, message: "No auth" } })));
    const result = await llm.completeJson(req());
    assert.deepEqual([bodies.length, result.outcome, result.emptyReason, result.usage.completionTokens], [2, "max_tokens", "max_tokens_no_content", 2000]);
  });
});
