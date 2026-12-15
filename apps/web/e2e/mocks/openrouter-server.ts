// A local OpenRouter (phase-07 plan §12.2; orchestrator decision 2026-11-17: no OpenRouter key exists yet, so the
// OpenRouter clients are built and tested against this). It speaks OpenRouter's OpenAI-compatible chat completions API
// on 127.0.0.1 (default 4013 + E2E_PORT_OFFSET, so 4713 for P7) and replays recorded-shape responses from the fixtures
// in ./openrouter/*.json: SSE with `: OPENROUTER PROCESSING` keep-alives, word deltas, parallel tool-call fragments,
// the usage chunk (with or without `cost`), mid-stream `error` chunks, refusals, `length` cuts, and the HTTP errors
// 400/401/402/403/404/408/429/502/503. Nothing here is a real model id; the response `model` echoes the request.
//
//   POST /api/v1/chat/completions   Bearer key required (any non-empty one); the body is validated with the contract's
//                                   `ChatRequest` (400 like the real API). Then, in order:
//                                   1. a model emulation set with /__mock/model: `down` → the next of `models[]` serves;
//                                      `noTools` / `noStructured` / `noReasoning` → 404 "No endpoints found …";
//                                   2. the first queued scenario whose `match` (regex on the last user message) and
//                                      `model` fit (each serves `times` requests);
//                                   3. otherwise a scripted answer from apps/web/lib/coach/llm/mock-scripts.ts (the same
//                                      text the mock provider gives), streamed or not as asked.
//   GET  /api/v1/models             the emulated models with `supported_parameters`
//   POST /__mock/scenario {name, match?, model?, times?, content?}   queue a fixture (`content` fills {{content}})
//   POST /__mock/model {model, down?, noTools?, noStructured?, noReasoning?, omitCost?, price?:{prompt,completion}}
//   POST /__mock/config {chunkDelayMs?}
//   GET  /__mock/state              recorded requests (bodies, scenario, aborted + when), queue, models
//   POST /__mock/reset   ·   GET /__health
//
// Run: `npx tsx e2e/mocks/openrouter-server.ts [--port 4713]`. Loopback only; it never calls out.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ChatRequest } from "@repo/contracts/internal/openrouter";
import { ANSWER_SCHEMA_NAME } from "@repo/chess-analysis/coach/answer";
import { answerFor, askedMoveFromMessages, catalogueItems, chunkText, claimsFromMessages, G01_ASKED_MOVE, itemsJson, lastUserText, pickClaims } from "../../lib/coach/llm/mock-scripts";

export const DEFAULT_OPENROUTER_FAKE_PORT = 4013;
const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "openrouter");

type Json = Record<string, unknown>;
export type Frame = { comment: string } | { data: unknown } | { done: true } | { delayMs: number } | { hang: true };
export type Fixture = {
  note: string;
  status: number;
  headers?: Record<string, string>;
  stream?: Frame[];
  json?: unknown;
  body?: unknown;
};

export function loadFixtures(dir = FIXTURE_DIR): Map<string, Fixture> {
  const out = new Map<string, Fixture>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    out.set(file.replace(/\.json$/, ""), JSON.parse(readFileSync(path.join(dir, file), "utf8")) as Fixture);
  }
  return out;
}

export type ModelEmulation = {
  down?: boolean;
  noTools?: boolean;
  noStructured?: boolean;
  noReasoning?: boolean;
  omitCost?: boolean;
  /** USD per MTok for `usage.cost` (default 1 / 4). */
  price?: { prompt: number; completion: number };
};

export type QueuedScenario = { name: string; match?: string; model?: string; times: number; content?: string };

export type RecordedRequest = {
  at: number;
  body: Json;
  scenario: string;
  status: number;
  servedModel: string | null;
  aborted: boolean;
  closedAt: number | null;
};

export type FakeState = {
  scenarios: QueuedScenario[];
  models: Map<string, ModelEmulation>;
  requests: RecordedRequest[];
  chunkDelayMs: number;
};

export function freshState(): FakeState {
  return { scenarios: [], models: new Map(), requests: [], chunkDelayMs: 5 };
}

const MAX_REQUESTS = 2_000;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function apiError(res: ServerResponse, status: number, message: string) {
  sendJson(res, status, { error: { code: status, message } });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Usage of a fixture with `cost: "{{cost}}"`: priced from the model emulation, or removed when `omitCost`. */
function priceUsage(node: unknown, emu: ModelEmulation | undefined): unknown {
  if (Array.isArray(node)) return node.map((n) => priceUsage(n, emu));
  if (!node || typeof node !== "object") return node;
  const obj = { ...(node as Json) };
  if (obj.cost === "{{cost}}" && typeof obj.prompt_tokens === "number" && typeof obj.completion_tokens === "number") {
    if (emu?.omitCost) delete obj.cost;
    else {
      const p = emu?.price ?? { prompt: 1, completion: 4 };
      obj.cost = Number(((obj.prompt_tokens * p.prompt + obj.completion_tokens * p.completion) / 1e6).toFixed(9));
    }
  }
  for (const [k, v] of Object.entries(obj)) if (v && typeof v === "object") obj[k] = priceUsage(v, emu);
  return obj;
}

/** Fills {{id}}, {{model}}, {{provider}}, {{created}} (a number) and {{content}} in a fixture value. */
export function fill(node: unknown, vars: { id: string; model: string; provider: string; created: number; content?: string }, emu?: ModelEmulation): unknown {
  const walk = (n: unknown): unknown => {
    if (typeof n === "string") {
      if (n === "{{created}}") return vars.created;
      return n
        .replaceAll("{{id}}", vars.id)
        .replaceAll("{{model}}", vars.model)
        .replaceAll("{{provider}}", vars.provider)
        .replaceAll("{{content}}", vars.content ?? "");
    }
    if (Array.isArray(n)) return n.map(walk);
    if (n && typeof n === "object") return Object.fromEntries(Object.entries(n as Json).map(([k, v]) => [k, walk(v)]));
    return n;
  };
  return priceUsage(walk(node), emu);
}

/** A scripted answer as recorded-shape frames (role chunk, word deltas, finish + usage chunk, [DONE]). */
export function scriptedFixture(text: string, promptChars: number): Fixture {
  const chunk = (delta: Json, finish: string | null = null, usage?: Json) => ({
    id: "{{id}}",
    object: "chat.completion.chunk",
    created: "{{created}}",
    model: "{{model}}",
    provider: "{{provider}}",
    choices: [{ index: 0, delta, finish_reason: finish, native_finish_reason: finish, logprobs: null }],
    ...(usage ? { usage } : {}),
  });
  const usage = {
    prompt_tokens: Math.ceil(promptChars / 4),
    completion_tokens: Math.ceil(text.length / 4),
    total_tokens: Math.ceil(promptChars / 4) + Math.ceil(text.length / 4),
    cost: "{{cost}}",
    is_byok: false,
    prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0, audio_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 0, image_tokens: 0 },
  };
  return {
    note: "scripted answer (lib/coach/llm/mock-scripts.ts)",
    status: 200,
    headers: { "x-generation-id": "{{id}}" },
    stream: [
      { comment: "OPENROUTER PROCESSING" },
      { data: chunk({ role: "assistant", content: "" }) },
      ...chunkText(text).map((w) => ({ data: chunk({ role: "assistant", content: w }) })),
      { data: chunk({ role: "assistant", content: "" }, "stop") },
      { data: chunk({ role: "assistant", content: "" }, "stop", usage) },
      { done: true },
    ],
    json: {
      id: "{{id}}",
      object: "chat.completion",
      created: "{{created}}",
      model: "{{model}}",
      provider: "{{provider}}",
      choices: [{ index: 0, message: { role: "assistant", content: text, refusal: null }, finish_reason: "stop", native_finish_reason: "stop" }],
      usage,
    },
  };
}

const NO_TOOLS = "No endpoints found that support tool use. To learn more about provider routing, visit: https://openrouter.ai/docs/provider-routing";
const NO_PARAMS = "No endpoints found that can handle the requested parameters. To learn more about provider routing, visit: https://openrouter.ai/docs/provider-routing";

export function createOpenRouterFake(opts: { state?: FakeState; fixtures?: Map<string, Fixture> } = {}) {
  const state = opts.state ?? freshState();
  const fixtures = opts.fixtures ?? loadFixtures();

  async function completions(req: IncomingMessage, res: ServerResponse) {
    const auth = req.headers.authorization ?? "";
    if (!/^Bearer\s+\S+/.test(auth)) return apiError(res, 401, "No auth credentials found");
    let raw: unknown;
    try {
      raw = JSON.parse(await readBody(req));
    } catch {
      return apiError(res, 400, "Invalid JSON body");
    }
    const parsed = ChatRequest.safeParse(raw);
    if (!parsed.success) return apiError(res, 400, `Invalid request: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ").slice(0, 300)}`);
    const body = parsed.data;
    const record: RecordedRequest = { at: Date.now(), body: raw as Json, scenario: "", status: 0, servedModel: null, aborted: false, closedAt: null };
    state.requests.push(record);
    if (state.requests.length > MAX_REQUESTS) state.requests.shift();
    res.on("close", () => {
      record.closedAt = Date.now();
      if (!res.writableFinished) record.aborted = true;
    });

    // 1. Model emulation: fallbacks over `models[]`, then missing capabilities.
    // `models[]` (the client puts the primary first) is the order OpenRouter tries; else the single `model`.
    const ordered = body.models ?? (body.model ? [body.model] : []);
    const served = ordered.find((m) => !state.models.get(m)?.down) ?? null;
    if (!served) {
      record.scenario = "model-down";
      record.status = 503;
      return apiError(res, 503, "No available model provider meets your routing requirements");
    }
    record.servedModel = served;
    const emu = state.models.get(served);
    const userText = lastUserText(body.messages);
    if (emu?.noTools && body.tools?.length) {
      record.scenario = "emulated:no-tools";
      record.status = 404;
      return apiError(res, 404, NO_TOOLS);
    }
    if ((emu?.noStructured && body.response_format) || (emu?.noReasoning && body.reasoning)) {
      record.scenario = "emulated:no-params";
      record.status = 404;
      return apiError(res, 404, NO_PARAMS);
    }

    // 2. A queued scenario, else 3. the scripted answer.
    const qi = state.scenarios.findIndex((s) => (!s.match || new RegExp(s.match, "i").test(userText)) && (!s.model || s.model === served));
    let fixture: Fixture | undefined;
    let content: string | undefined;
    if (qi >= 0) {
      const q = state.scenarios[qi]!;
      fixture = fixtures.get(q.name);
      content = q.content;
      record.scenario = q.name;
      q.times -= 1;
      if (q.times <= 0) state.scenarios.splice(qi, 1);
      if (!fixture) return apiError(res, 500, `unknown scenario ${q.name}`);
    } else if ((body.response_format as { json_schema?: { name?: string } } | undefined)?.json_schema?.name === ANSWER_SCHEMA_NAME || /<claims>\n/.test(userText)) {
      // Coach catalogue (PROMPT_VERSION 7): the structured answer, from the claims the prompt lists (as the mock
      // provider). A model without structured output (the request went without `response_format`) still answers the
      // system prompt's JSON shape, as a real model is asked to.
      const claims = claimsFromMessages(body.messages);
      const question = /<question>\n([\s\S]*?)\n<\/question>/.exec(userText)?.[1] ?? userText;
      const ids = pickClaims(claims, { question, askedMove: askedMoveFromMessages(body.messages) });
      fixture = scriptedFixture(itemsJson(catalogueItems(ids)), JSON.stringify(body.messages).length);
      record.scenario = "script:catalogue";
    } else {
      const askedMove = /18…Bg3|19\.\s?Qd2/.test(userText) ? G01_ASKED_MOVE : undefined;
      const answer = answerFor({ question: userText, grounded: askedMove ? { askedMove } : undefined });
      const promptChars = JSON.stringify(body.messages).length;
      fixture = scriptedFixture(answer.sentences.join(" "), promptChars);
      record.scenario = `script:${answer.id}`;
    }
    const vars = { id: `gen-${Date.now()}-${randomBytes(6).toString("hex")}`, model: served, provider: "FakeProvider", created: Math.floor(Date.now() / 1000), content };
    const headers = (fill(fixture.headers ?? {}, vars, emu) ?? {}) as Record<string, string>;
    record.status = fixture.status;

    if (fixture.status !== 200) return sendJson(res, fixture.status, fill(fixture.body ?? { error: { code: fixture.status, message: "error" } }, vars, emu), headers);
    if (!body.stream) return sendJson(res, 200, fill(fixture.json ?? { error: { code: 502, message: "Provider returned error" } }, vars, emu), headers);
    if (!fixture.stream) return apiError(res, 500, `scenario ${record.scenario} has no stream`);

    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", ...headers });
    res.flushHeaders();
    for (const frame of fixture.stream) {
      if (res.destroyed || record.aborted) return;
      if ("hang" in frame) return; // keep the socket open until the client leaves
      if ("delayMs" in frame) {
        await sleep(frame.delayMs);
        continue;
      }
      if ("comment" in frame) res.write(`: ${frame.comment}\n\n`);
      else if ("done" in frame) res.write("data: [DONE]\n\n");
      else res.write(`data: ${JSON.stringify(fill(frame.data, vars, emu))}\n\n`);
      if (state.chunkDelayMs > 0) await sleep(state.chunkDelayMs);
    }
    res.end();
  }

  async function control(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (url.pathname === "/__health") return sendJson(res, 200, { ok: true, fixtures: [...fixtures.keys()] });
    if (url.pathname === "/__mock/state" && req.method === "GET") {
      return sendJson(res, 200, { requests: state.requests, scenarios: state.scenarios, models: Object.fromEntries(state.models), chunkDelayMs: state.chunkDelayMs });
    }
    if (url.pathname === "/__mock/reset" && req.method === "POST") {
      state.scenarios.length = 0;
      state.models.clear();
      state.requests.length = 0;
      state.chunkDelayMs = 5;
      return sendJson(res, 200, { ok: true });
    }
    const input = JSON.parse((await readBody(req)) || "{}") as Json;
    if (url.pathname === "/__mock/scenario" && req.method === "POST") {
      const name = String(input.name ?? "");
      if (!fixtures.has(name)) return sendJson(res, 400, { error: `unknown scenario ${name}`, known: [...fixtures.keys()] });
      const times = Number(input.times ?? 1);
      state.scenarios.push({
        name,
        times: Number.isInteger(times) && times > 0 ? times : 1,
        ...(typeof input.match === "string" ? { match: input.match } : {}),
        ...(typeof input.model === "string" ? { model: input.model } : {}),
        ...(typeof input.content === "string" ? { content: input.content } : {}),
      });
      return sendJson(res, 200, { ok: true, queued: state.scenarios.length });
    }
    if (url.pathname === "/__mock/model" && req.method === "POST") {
      const model = String(input.model ?? "");
      if (!model) return sendJson(res, 400, { error: "model is required" });
      if (input.clear) state.models.delete(model);
      else {
        const emu: ModelEmulation = {};
        for (const key of ["down", "noTools", "noStructured", "noReasoning", "omitCost"] as const) if (typeof input[key] === "boolean") emu[key] = input[key];
        const price = input.price as ModelEmulation["price"] | undefined;
        if (price && typeof price.prompt === "number" && typeof price.completion === "number") emu.price = { prompt: price.prompt, completion: price.completion };
        state.models.set(model, { ...(state.models.get(model) ?? {}), ...emu });
      }
      return sendJson(res, 200, { ok: true });
    }
    if (url.pathname === "/__mock/config" && req.method === "POST") {
      if (typeof input.chunkDelayMs === "number" && input.chunkDelayMs >= 0) state.chunkDelayMs = Math.min(input.chunkDelayMs, 5_000);
      return sendJson(res, 200, { ok: true, chunkDelayMs: state.chunkDelayMs });
    }
    return sendJson(res, 404, { error: "not found" });
  }

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void (async () => {
      if (url.pathname === "/api/v1/chat/completions" && req.method === "POST") return completions(req, res);
      if (url.pathname === "/api/v1/models" && req.method === "GET") {
        const data = [...state.models.entries()].map(([id, emu]) => ({
          id,
          supported_parameters: ["max_tokens", ...(emu.noTools ? [] : ["tools", "tool_choice"]), ...(emu.noStructured ? [] : ["response_format", "structured_outputs"]), ...(emu.noReasoning ? [] : ["reasoning"])],
        }));
        return sendJson(res, 200, { data });
      }
      if (url.pathname.startsWith("/__")) return control(req, res, url);
      return apiError(res, 404, "Not Found");
    })().catch((error: unknown) => {
      if (!res.headersSent) sendJson(res, 500, { error: String(error instanceof Error ? error.message : error).slice(0, 200) });
      else res.destroy();
    });
  });
  return { server, state, fixtures };
}

function argOf(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const port = Number(argOf("--port") ?? DEFAULT_OPENROUTER_FAKE_PORT + (Number(process.env.E2E_PORT_OFFSET ?? 0) || 0));
  const { server, fixtures } = createOpenRouterFake();
  server.listen(port, "127.0.0.1", () => {
    process.stdout.write(`openrouter fake on http://127.0.0.1:${port}/api/v1 (${fixtures.size} fixtures)\n`);
  });
}
