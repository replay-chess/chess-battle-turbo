// Provider selection and the LLM layer's safety checks (plan §11.4, §12.1 `llm/index.test.ts` + the secrets checks;
// interface-check §0): `mock` is refused in a production app, `openrouter` under PERF_AUTH_BYPASS, OPENROUTER_BASE_URL
// is honoured only with test hooks on, env is parsed strictly. Static: the key has no NEXT_PUBLIC_ twin, the provider
// modules import `server-only`, and no model id is written in the LLM code, its tests or fixtures (only .env.example).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as nodeModule from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});

const { getLlm, llmConfigFromEnv, resetLlmForTests, resolveProviderName, systemCacheTtl, LlmConfigError } = await import("./index");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "../../..");
const REPO = path.resolve(WEB, "../..");

const DEV = { production: false, testHooks: false };
const PROD = { production: true, testHooks: false };
const HOOKS = { production: false, testHooks: true };
const OR = { COACH_LLM_PROVIDER: "openrouter", OPENROUTER_API_KEY: "sk-or-placeholder", COACH_CHAT_MODEL: "local-fake/chat" };

describe("provider selection", () => {
  it("unset: mock outside production, openrouter in a production app", () => {
    assert.equal(resolveProviderName({}, DEV), "mock");
    assert.equal(resolveProviderName({}, PROD), "openrouter");
    assert.equal(resolveProviderName({ COACH_LLM_PROVIDER: "openrouter" }, DEV), "openrouter");
  });

  it("mock is refused in a production app (explicitly or not)", () => {
    assert.throws(() => resolveProviderName({ COACH_LLM_PROVIDER: "mock" }, PROD), LlmConfigError);
    assert.throws(() => llmConfigFromEnv({ COACH_LLM_PROVIDER: "mock" }, PROD), /refused in a production app/);
  });

  it("openrouter is refused under PERF_AUTH_BYPASS=true (k6 and e2e never spend)", () => {
    assert.throws(() => resolveProviderName({ ...OR, PERF_AUTH_BYPASS: "true" }, DEV), /PERF_AUTH_BYPASS/);
    assert.throws(() => resolveProviderName({ PERF_AUTH_BYPASS: "true" }, PROD), LlmConfigError);
    assert.equal(resolveProviderName({ COACH_LLM_PROVIDER: "mock", PERF_AUTH_BYPASS: "true" }, DEV), "mock");
  });

  it("an unknown provider name fails", () => {
    assert.throws(() => resolveProviderName({ COACH_LLM_PROVIDER: "anthropic" }, DEV), /must be one of openrouter, mock/);
  });
});

describe("OpenRouter settings from env", () => {
  it("requires the key and the chat model; the text model is optional", () => {
    assert.throws(() => llmConfigFromEnv({ ...OR, OPENROUTER_API_KEY: "" }, DEV), /OPENROUTER_API_KEY/);
    assert.throws(() => llmConfigFromEnv({ ...OR, COACH_CHAT_MODEL: " " }, DEV), /COACH_CHAT_MODEL/);
    const cfg = llmConfigFromEnv(OR, PROD);
    assert.equal(cfg.provider, "openrouter");
    if (cfg.provider !== "openrouter") return;
    assert.deepEqual(
      { ...cfg.settings, apiKey: "(redacted)" },
      {
        apiKey: "(redacted)",
        baseUrl: "https://openrouter.ai/api/v1",
        chatModel: "local-fake/chat",
        textModel: null,
        chatFallbackModels: [],
        textFallbackModels: [],
        providerPrefs: null,
        prices: null,
        promptCache: true,
        systemCacheTtl: "5m",
        effort: "low",
        textEffort: "low",
        maxTokens: 1500,
        timeoutMs: 30_000,
      },
    );
  });

  it("reads every optional name", () => {
    const cfg = llmConfigFromEnv(
      {
        ...OR,
        COACH_TEXT_MODEL: "local-fake/text",
        COACH_CHAT_FALLBACK_MODELS: "local-fake/b, local-fake/c",
        COACH_TEXT_FALLBACK_MODELS: "local-fake/d",
        COACH_OPENROUTER_PROVIDER_PREFS: '{"data_collection":"deny","sort":"latency"}',
        COACH_MODEL_PRICES: '{"local-fake/chat":{"prompt":2,"completion":10,"cacheRead":0.2}}',
        COACH_PROMPT_CACHE: "off",
        COACH_SYSTEM_CACHE_TTL: "1h",
        COACH_EFFORT: "medium",
        COACH_TEXT_EFFORT: "none",
        COACH_MAX_TOKENS: "900",
      },
      DEV,
    );
    if (cfg.provider !== "openrouter") return assert.fail("expected openrouter");
    const s = cfg.settings;
    assert.deepEqual([s.textModel, s.chatFallbackModels, s.textFallbackModels], ["local-fake/text", ["local-fake/b", "local-fake/c"], ["local-fake/d"]]);
    assert.deepEqual(s.providerPrefs, { data_collection: "deny", sort: "latency" });
    assert.deepEqual(s.prices, { "local-fake/chat": { prompt: 2, completion: 10, cacheRead: 0.2 } });
    assert.deepEqual([s.promptCache, s.systemCacheTtl, s.effort, s.textEffort, s.maxTokens], [false, "1h", "medium", "none", 900]);
  });

  it("malformed values fail as config errors", () => {
    for (const bad of [
      { COACH_OPENROUTER_PROVIDER_PREFS: "{nope" },
      { COACH_OPENROUTER_PROVIDER_PREFS: '{"dataCollection":"deny"}' },
      { COACH_MODEL_PRICES: '{"x":{"prompt":"2"}}' },
      { COACH_PROMPT_CACHE: "sometimes" },
      { COACH_SYSTEM_CACHE_TTL: "10m" },
      { COACH_EFFORT: "extreme" },
      { COACH_TEXT_EFFORT: "fast" },
      { COACH_MAX_TOKENS: "0" },
    ]) {
      assert.throws(() => llmConfigFromEnv({ ...OR, ...bad }, DEV), LlmConfigError, JSON.stringify(bad));
    }
  });

  it("OPENROUTER_BASE_URL is honoured only with test hooks on; otherwise ignored (and reported)", () => {
    const env = { ...OR, OPENROUTER_BASE_URL: "http://127.0.0.1:4713/api/v1/" };
    const hooked = llmConfigFromEnv(env, HOOKS);
    assert.equal(hooked.provider === "openrouter" && hooked.settings.baseUrl, "http://127.0.0.1:4713/api/v1");
    assert.equal(hooked.baseUrlIgnored, false);
    for (const opts of [DEV, PROD]) {
      const plain = llmConfigFromEnv(env, opts);
      assert.equal(plain.provider === "openrouter" && plain.settings.baseUrl, "https://openrouter.ai/api/v1");
      assert.equal(plain.baseUrlIgnored, true);
    }
    assert.throws(() => llmConfigFromEnv({ ...OR, OPENROUTER_BASE_URL: "http://evil.example/api/v1" }, HOOKS), LlmConfigError);
  });
});

describe("getLlm()", () => {
  const saved = { ...process.env };
  after(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    resetLlmForTests();
  });

  it("builds the configured provider once; resetLlmForTests re-reads env", () => {
    resetLlmForTests();
    process.env.COACH_LLM_PROVIDER = "mock";
    delete process.env.PERF_AUTH_BYPASS;
    const a = getLlm();
    assert.equal(a.name, "mock");
    assert.equal(getLlm(), a);
    assert.equal(systemCacheTtl(), "5m");
    resetLlmForTests();
    Object.assign(process.env, OR, { COACH_SYSTEM_CACHE_TTL: "1h" });
    assert.equal(getLlm().name, "openrouter");
    assert.equal(systemCacheTtl(), "1h");
  });
});

// ── Static checks ───────────────────────────────────────────────────────────────────────────────────────────────

const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "dist", "coverage", "playwright-report", "test-results", ".git", "generated"]);
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith(".next")) continue;
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|js|mjs|cjs|json|md)$/.test(name) || name.startsWith(".env")) out.push(full);
  }
  return out;
}

/** Real model ids look like `vendor/model` with a known vendor, or a family name with a version (`<family>-4…`). */
const MODEL_ID =
  /\b(?:anthropic|openai|google|meta-llama|mistralai|deepseek|qwen|x-ai|cohere|moonshotai|z-ai|amazon|microsoft|nvidia|perplexity|nousresearch|ai21|minimax|inflection)\/[a-z0-9]|\b(?:claude|gpt|gemini|llama|mixtral|mistral|grok|qwen|deepseek|sonnet|haiku|opus)-\d/i;

describe("static checks", () => {
  it("no NEXT_PUBLIC_ name for the OpenRouter key or base URL anywhere in the web app, the repo env files or turbo.json", () => {
    const needle = ["NEXT_PUBLIC", "OPENROUTER"].join("_");
    const self = fileURLToPath(import.meta.url);
    const files = [...walk(path.join(WEB, "app")), ...walk(path.join(WEB, "lib")), ...walk(path.join(WEB, "components")), ...walk(path.join(WEB, "features")), ...walk(path.join(WEB, "e2e")), ...walk(path.join(WEB, "scripts"))];
    for (const f of [path.join(WEB, ".env.example"), path.join(REPO, "turbo.json"), path.join(WEB, "next.config.js"), path.join(WEB, "next.config.ts"), path.join(WEB, "next.config.mjs")]) {
      try {
        statSync(f);
        files.push(f);
      } catch {
        // not every name exists
      }
    }
    const hits = files.filter((f) => f !== self && readFileSync(f, "utf8").includes(needle));
    assert.deepEqual(hits, []);
  });

  it("the provider modules import server-only first; the shared scripts and types do not (the fake server uses them)", () => {
    for (const f of ["index.ts", "openrouter.ts", "mock.ts"]) {
      const src = readFileSync(path.join(HERE, f), "utf8");
      const firstImport = src.split("\n").find((l) => l.startsWith("import "));
      assert.equal(firstImport, 'import "server-only";', f);
    }
    for (const f of ["mock-scripts.ts", "types.ts"]) assert.ok(!readFileSync(path.join(HERE, f), "utf8").includes('"server-only"'), f);
  });

  it("no model id literal in the LLM code, tests, fixtures and README (only .env.example carries examples)", () => {
    const files = [
      ...walk(path.join(WEB, "lib", "coach")),
      ...walk(path.join(WEB, "e2e", "mocks", "openrouter")),
      path.join(WEB, "e2e", "mocks", "openrouter-server.ts"),
      path.join(WEB, "e2e", "mocks", "openrouter-client.ts"),
      path.join(WEB, "e2e", "mocks", "openrouter-server.test.ts"),
      ...walk(path.join(REPO, "apps", "analysis-worker", "src", "llm")),
      path.join(REPO, "packages", "contracts", "src", "internal", "openrouter.ts"),
      path.join(REPO, "packages", "contracts", "src", "internal", "test", "openrouter.test.ts"),
    ];
    const hits: string[] = [];
    for (const f of files) {
      let text: string;
      try {
        text = readFileSync(f, "utf8");
      } catch {
        continue;
      }
      // This file names the pattern itself.
      if (f === fileURLToPath(import.meta.url)) text = text.replace(/const MODEL_ID =[\s\S]*?;\n/, "");
      text.split("\n").forEach((line, i) => {
        if (MODEL_ID.test(line)) hits.push(`${path.relative(REPO, f)}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    assert.deepEqual(hits, []);
    assert.ok(files.length > 20, "the scan found the LLM files");
  });

  it("the pattern does catch real-looking ids", () => {
    // Built from parts so this file itself carries no id-shaped literal.
    const samples = [["anthropic", "x"].join("/"), ["openai", "x"].join("/"), ["google", "x"].join("/"), ["claude", "4"].join("-"), ["gpt", "5"].join("-"), ["gemini", "2.5"].join("-")];
    for (const id of samples) assert.ok(MODEL_ID.test(id), id);
    for (const ok of ["local-fake/coach-chat", "mock", "vendor-a/chat-model", "Sonnet 5.5 notes"]) assert.ok(!MODEL_ID.test(ok), ok);
  });
});
