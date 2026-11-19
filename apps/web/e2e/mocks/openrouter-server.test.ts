// The local OpenRouter fake speaks what OpenRouter sends (plan §12.2; the shapes in lib/coach/llm/README.md): every
// fixture's frames and bodies parse with the contract's wire schemas, SSE framing is `: comment` / `data:` / blank
// line / `data: [DONE]`, requests are validated and authenticated, scenarios queue by match and model, model
// emulation (down, no tools, no structured output) answers like OpenRouter, and a client that leaves is recorded.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { ChatChunk, ChatResponse, ErrorResponse } from "@repo/contracts/internal/openrouter";
import { G01_ANSWERS } from "../../lib/coach/llm/mock-scripts";
import { FAKE_CHAT_MODEL, openrouterFakeAt, openrouterFakeEnv, OPENROUTER_FAKE_PORT } from "./openrouter-client";
import { createOpenRouterFake, fill, loadFixtures } from "./openrouter-server";

const fake = createOpenRouterFake();
let base = "";
let ctl: ReturnType<typeof openrouterFakeAt>;

before(async () => {
  await new Promise<void>((resolve) => fake.server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  ctl = openrouterFakeAt(base);
});
after(() => {
  fake.server.closeAllConnections();
  fake.server.close();
});
beforeEach(() => ctl.reset());

const BODY = (over: Record<string, unknown> = {}) => ({
  model: FAKE_CHAT_MODEL,
  stream: true,
  messages: [
    { role: "system", content: "rules" },
    { role: "user", content: "Why was 19.Qd2 a miss?" },
  ],
  ...over,
});

async function post(body: unknown, headers: Record<string, string> = { authorization: "Bearer sk-or-local-fake" }) {
  return fetch(`${base}/api/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
}

/** Splits an SSE body into events exactly as a client would. */
function sseEvents(text: string): { comments: string[]; data: string[] } {
  const comments: string[] = [];
  const data: string[] = [];
  for (const block of text.split("\n\n")) {
    if (!block) continue;
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) comments.push(line.slice(1).trim());
      else if (line.startsWith("data: ")) data.push(line.slice(6));
    }
  }
  return { comments, data };
}

describe("fixtures", () => {
  const fixtures = loadFixtures();
  const vars = { id: "gen-test", model: FAKE_CHAT_MODEL, provider: "FakeProvider", created: 1_763_450_000, content: '{"a":1}' };

  it("there are fixtures for text, tools, usage with and without cost, errors and capabilities", () => {
    for (const name of ["text-stream", "text-no-cost", "tool-calls-parallel", "mid-stream-error", "error-only-stream", "refusal", "max-tokens", "stream-hang", "http-429", "http-402", "http-503", "capability-tools", "capability-params", "json-structured", "json-fenced", "nonstream-error-200"]) {
      assert.ok(fixtures.has(name), name);
    }
  });

  it("every stream frame is a valid ChatChunk; every non-stream body a ChatResponse; every error body an ErrorResponse", () => {
    for (const [name, fx] of fixtures) {
      for (const frame of fx.stream ?? []) {
        if ("data" in frame) assert.equal(ChatChunk.safeParse(fill(frame.data, vars)).success, true, `${name} chunk`);
      }
      if (fx.json !== undefined) assert.equal(ChatResponse.safeParse(fill(fx.json, vars)).success, true, `${name} json`);
      if (fx.status !== 200) assert.equal(ErrorResponse.safeParse(fill(fx.body, vars)).success, true, `${name} body`);
      assert.ok(fx.note.length > 10, `${name} has a note`);
    }
  });

  it("fill: placeholders, a numeric created, priced usage (or no cost when omitted)", () => {
    const usage = { usage: { prompt_tokens: 1000, completion_tokens: 100, cost: "{{cost}}" }, model: "{{model}}", created: "{{created}}" };
    assert.deepEqual(fill(usage, vars, { price: { prompt: 2, completion: 10 } }), { usage: { prompt_tokens: 1000, completion_tokens: 100, cost: 0.003 }, model: FAKE_CHAT_MODEL, created: 1_763_450_000 });
    assert.deepEqual(fill(usage, vars, { omitCost: true }), { usage: { prompt_tokens: 1000, completion_tokens: 100 }, model: FAKE_CHAT_MODEL, created: 1_763_450_000 });
  });
});

describe("the fake server", () => {
  it("auth and validation: 401 without a key, 400 for an invalid body (both in OpenRouter's error shape)", async () => {
    const noKey = await post(BODY(), {});
    assert.equal(noKey.status, 401);
    assert.equal(ErrorResponse.safeParse(await noKey.json()).success, true);
    const bad = await post({ model: FAKE_CHAT_MODEL, messages: [], temperature: 2 });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: { message: string } }).error.message, /Invalid request/);
  });

  it("default: the scripted answer as SSE with a keep-alive, chunks, the usage chunk and [DONE]; non-streaming as JSON", async () => {
    const res = await post(BODY());
    assert.equal(res.headers.get("content-type"), "text/event-stream");
    assert.ok(res.headers.get("x-generation-id")?.startsWith("gen-"));
    const { comments, data } = sseEvents(await res.text());
    assert.deepEqual(comments, ["OPENROUTER PROCESSING"]);
    assert.equal(data.at(-1), "[DONE]");
    const chunks = data.slice(0, -1).map((d) => ChatChunk.parse(JSON.parse(d)));
    const text = chunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("");
    assert.equal(text, G01_ANSWERS.why_marked.join(" "));
    assert.equal(typeof chunks.at(-1)?.usage?.cost, "number");
    const json = ChatResponse.parse(await (await post(BODY({ stream: false }))).json());
    assert.equal(json.choices?.[0]?.message.content, G01_ANSWERS.why_marked.join(" "));
    const state = await ctl.state();
    assert.deepEqual(state.requests.map((r) => r.scenario), ["script:g01.why_marked.q", "script:g01.why_marked.q"]);
  });

  it("scenarios: matched by question and model, consumed per `times`", async () => {
    await ctl.scenario("http-503", { match: "Tal", times: 2 });
    await ctl.scenario("http-402", { model: "local-fake/other" });
    assert.equal((await post(BODY())).status, 200);
    const tal = BODY({ messages: [{ role: "user", content: "What would Tal play?" }] });
    assert.equal((await post(tal)).status, 503);
    assert.equal((await post(tal)).status, 503);
    assert.equal((await post(tal)).status, 200);
    assert.equal((await post(BODY({ model: "local-fake/other" }))).status, 402);
    await assert.rejects(ctl.scenario("no-such-fixture" as "http-402"));
  });

  it("model emulation: down → the next of models[]; no tools / no structured output → OpenRouter's 404s; /models lists support", async () => {
    await ctl.model(FAKE_CHAT_MODEL, { down: true });
    const res = await post(BODY({ stream: false, models: [FAKE_CHAT_MODEL, "local-fake/backup"] }));
    assert.equal(ChatResponse.parse(await res.json()).model, "local-fake/backup");
    assert.equal((await post(BODY())).status, 503);
    await ctl.model("local-fake/plain", { noTools: true, noStructured: true });
    const tools = [{ type: "function", function: { name: "legal_moves", parameters: { type: "object" } } }];
    const t = await post(BODY({ model: "local-fake/plain", tools }));
    assert.equal(t.status, 404);
    assert.match(((await t.json()) as { error: { message: string } }).error.message, /^No endpoints found that support tool use/);
    const f = await post(BODY({ model: "local-fake/plain", response_format: { type: "json_object" } }));
    assert.match(((await f.json()) as { error: { message: string } }).error.message, /^No endpoints found that can handle the requested parameters/);
    const models = (await (await fetch(`${base}/api/v1/models`)).json()) as { data: { id: string; supported_parameters: string[] }[] };
    const plain = models.data.find((m) => m.id === "local-fake/plain");
    assert.ok(plain && !plain.supported_parameters.includes("tools") && !plain.supported_parameters.includes("response_format"));
  });

  it("a client that leaves a hanging stream is recorded as aborted, with when", async () => {
    await ctl.scenario("stream-hang");
    const controller = new AbortController();
    const res = await fetch(`${base}/api/v1/chat/completions`, { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json" }, body: JSON.stringify(BODY()), signal: controller.signal });
    const reader = res.body!.getReader();
    await reader.read();
    controller.abort();
    await reader.cancel().catch(() => undefined);
    for (let i = 0; i < 50; i += 1) {
      const rec = (await ctl.state()).requests[0]!;
      if (rec.closedAt) return assert.equal(rec.aborted, true);
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail("not recorded");
  });

  it("the client helper's env points the real OpenRouter clients at the fake (port 4013 + offset)", () => {
    const env = openrouterFakeEnv();
    assert.equal(env.COACH_LLM_PROVIDER, "openrouter");
    assert.equal(env.OPENROUTER_BASE_URL, `http://127.0.0.1:${OPENROUTER_FAKE_PORT}/api/v1`);
    assert.equal(OPENROUTER_FAKE_PORT, 4013 + (Number(process.env.E2E_PORT_OFFSET ?? 0) || 0));
  });
});
