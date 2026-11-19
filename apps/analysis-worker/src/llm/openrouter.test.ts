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
    { apiKey: "sk-or-test-placeholder", baseUrl: `${base}/api/v1`, textModel: TEXT, textFallbackModels: [], providerPrefs: null, prices: null, promptCache: true, timeoutMs: 10_000, ...over },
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
    await ctl("/__mock/scenario", { name: "max-tokens" });
    assert.equal((await client().llm.completeJson(req())).outcome, "max_tokens");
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
