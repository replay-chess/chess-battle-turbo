// Secrets and test hooks of the ask pipeline (phase-07 plan §11.4, §12.1 secrets.test; D22; OpenRouter per
// interface-check §0). Static and unit checks:
//   - the OpenRouter key is read in one module (lib/coach/llm/index.ts) and never under a NEXT_PUBLIC_ name;
//   - no client module (a "use client" file, or anything under components/ or features/) imports the pipeline, the
//     LLM layer, the engine client or the prompt, so neither the key path nor the system prompt can reach a bundle;
//   - no model id literal in the coach routes, the pipeline or its tests (models are env: COACH_CHAT_MODEL);
//   - the engine client signs with the web's worker-only kid `webwk`, never `web`;
//   - the `x-rc-fault` coach modes are inert unless APP_ENV is dev/test AND ALLOW_TEST_HOOKS=1 AND x-e2e-token matches.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { COACH_FAULT_MODES, coachFaults, NO_FAULTS } from "./faults";
import { MOCK_FAULTS } from "./llm/types";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "../..");

function walk(dir: string, out: string[] = []): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (name === "node_modules" || name.startsWith(".next")) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) out.push(full);
  }
  return out;
}

const SELF = fileURLToPath(import.meta.url);
const src = (f: string) => readFileSync(f, "utf8");

describe("the OpenRouter key", () => {
  it("is read in lib/coach/llm/index.ts only, and never under a NEXT_PUBLIC_ name", () => {
    const readers = [...walk(path.join(WEB, "lib")), ...walk(path.join(WEB, "app")), ...walk(path.join(WEB, "components")), ...walk(path.join(WEB, "features"))]
      .filter((f) => f !== SELF && !f.endsWith(".test.ts"))
      .filter((f) => /process\.env\.OPENROUTER_API_KEY|env\.OPENROUTER_API_KEY/.test(src(f)))
      .map((f) => path.relative(WEB, f));
    assert.deepEqual(readers, ["lib/coach/llm/index.ts"]);
    const needle = ["NEXT", "PUBLIC", "OPENROUTER"].join("_");
    const leaks = [...walk(path.join(WEB, "lib")), ...walk(path.join(WEB, "app"))].filter((f) => f !== SELF && src(f).includes(needle));
    assert.deepEqual(leaks, []);
  });
});

describe("server-only reach", () => {
  const SERVER_MODULES = /@\/lib\/coach\/(ask\.server|persist\.server|tools|engine-client|prompt|prompts\/system-v1|faults|llm(\/[a-z-]+)?)["']/;

  it("no client module imports the pipeline, the LLM layer, the engine client or the prompt", () => {
    const clientish = [...walk(path.join(WEB, "components")), ...walk(path.join(WEB, "features")), ...walk(path.join(WEB, "app"))].filter((f) => {
      const text = src(f);
      return /^\s*["']use client["']/m.test(text) || f.includes(`${path.sep}components${path.sep}`) || f.includes(`${path.sep}features${path.sep}`);
    });
    const hits = clientish.filter((f) => !f.endsWith(".test.ts") && SERVER_MODULES.test(src(f))).map((f) => path.relative(WEB, f));
    assert.deepEqual(hits, []);
    assert.ok(clientish.length > 50, "the scan found the client modules");
  });

  it("the two streaming routes reach the LLM layer only through the pipeline's lazy import", () => {
    for (const f of ["app/api/coach/messages/route.ts", "app/api/coach/messages/[ref]/retry/route.ts", "lib/coach/ask.server.ts"]) {
      assert.ok(!/from ["']@?\/?(lib\/coach\/)?\.?\/?llm(\/index)?["']/.test(src(path.join(WEB, f))), `${f} imports lib/coach/llm statically`);
    }
    assert.match(src(path.join(HERE, "ask.server.ts")), /await import\("\.\/llm"\)/);
  });
});

describe("no model id literal", () => {
  // Real model ids look like `vendor/model` or `<family>-<version>`; built from parts so this file names none.
  const vendors = ["anthropic", "openai", "google", "meta-llama", "mistralai", "deepseek", "qwen", "x-ai", "cohere"].join("|");
  const families = ["claude", "gpt", "gemini", "llama", "mistral", "grok", "sonnet", "haiku", "opus"].join("|");
  const MODEL = new RegExp(`\\b(?:${vendors})\\/[a-z0-9]|\\b(?:${families})-\\d`, "i");

  it("in the coach routes, the pipeline and the coach route tests", () => {
    const files = [...walk(path.join(WEB, "app", "api", "coach")), ...walk(path.join(WEB, "lib", "coach")), ...walk(path.join(WEB, "test", "api", "coach")), path.join(WEB, "test", "integration", "coach-query-budget.int.test.ts")];
    const hits: string[] = [];
    for (const f of files) {
      if (f === SELF) continue;
      let text = "";
      try {
        text = src(f);
      } catch {
        continue;
      }
      text.split("\n").forEach((line, i) => {
        if (MODEL.test(line)) hits.push(`${path.relative(WEB, f)}:${i + 1}`);
      });
    }
    assert.deepEqual(hits, []);
    assert.ok(MODEL.test(["openai", "x"].join("/")) && !MODEL.test("local-fake/coach-chat"));
  });
});

describe("the engine client", () => {
  it("signs web → worker calls with workerSignature (kid webwk), never the socket's `web` kid", () => {
    const text = src(path.join(HERE, "engine-client.ts"));
    assert.match(text, /workerSignature\(env, "POST", ENGINE_ANALYSE_PATH/);
    assert.ok(!/kid:\s*["']web["']/.test(text));
    assert.ok(!/signInternal\(/.test(text), "signing goes through the one helper");
  });
});

describe("x-rc-fault coach modes (D22)", () => {
  const H = (h: Record<string, string>) => new Headers(h);
  const ON = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", E2E_TEST_TOKEN: "tok-123" };

  it("honoured with test hooks on and the right token", () => {
    assert.deepEqual(coachFaults(H({ "x-rc-fault": "unverified_twice", "x-rc-fault-at": "2", "x-e2e-token": "tok-123" }), ON), { llm: "unverified_twice", engineDown: false, unverifiedAt: 2 });
    assert.deepEqual(coachFaults(H({ "x-rc-fault": "engine_down", "x-e2e-token": "tok-123" }), ON), { engineDown: true });
    assert.deepEqual(coachFaults(H({ "x-rc-fault": "nonsense", "x-e2e-token": "tok-123" }), ON), NO_FAULTS);
    assert.deepEqual(coachFaults(H({ "x-rc-fault": "429", "x-e2e-token": "tok-123" }), ON), NO_FAULTS, "route()'s HTTP faults are not coach modes");
  });

  it("inert in production, without ALLOW_TEST_HOOKS, and with a wrong or missing token", () => {
    const h = { "x-rc-fault": "llm_down", "x-e2e-token": "tok-123" };
    assert.deepEqual(coachFaults(H(h), { ...ON, NEXT_PUBLIC_APP_ENV: "production" }), NO_FAULTS);
    assert.deepEqual(coachFaults(H(h), { ...ON, NEXT_PUBLIC_APP_ENV: "dev", ALLOW_TEST_HOOKS: undefined }), NO_FAULTS);
    assert.deepEqual(coachFaults(H({ ...h, "x-e2e-token": "wrong" }), ON), NO_FAULTS);
    assert.deepEqual(coachFaults(H({ "x-rc-fault": "llm_down" }), ON), NO_FAULTS);
    assert.deepEqual(coachFaults(H(h), { ...ON, E2E_TEST_TOKEN: undefined }), NO_FAULTS);
  });

  it("the modes are the mock's faults plus engine_down (plan §11.4 list)", () => {
    assert.deepEqual([...COACH_FAULT_MODES].sort(), [...MOCK_FAULTS, "engine_down"].sort());
    for (const m of ["llm_down", "engine_down", "unverified_once", "unverified_twice", "timeout", "refusal", "slow", "max_tokens", "tool_round"]) {
      assert.ok((COACH_FAULT_MODES as readonly string[]).includes(m), m);
    }
  });
});
