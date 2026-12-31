// Worker LLM config (plan §7.11, §11.4; interface-check §0): provider choice per APP_ENV, the production refusal of the
// mock, OPENROUTER_BASE_URL only with APP_ENV dev|test, required names, and that the boot description never shows the key.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createWorkerLlm, describeLlm, llmConfigFromEnv, OpenRouterConfigError } from "./index";

const OR = { COACH_LLM_PROVIDER: "openrouter", OPENROUTER_API_KEY: "sk-or-placeholder-secret", COACH_TEXT_MODEL: "local-fake/text" };

describe("worker llmConfigFromEnv", () => {
  it("unset provider: openrouter in production, mock elsewhere; mock refused in production", () => {
    assert.equal(llmConfigFromEnv({}, "dev").provider, "mock");
    assert.equal(llmConfigFromEnv({}, "test").provider, "mock");
    assert.throws(() => llmConfigFromEnv({}, "production"), /OPENROUTER_API_KEY/);
    assert.equal(llmConfigFromEnv(OR, "production").provider, "openrouter");
    assert.throws(() => llmConfigFromEnv({ COACH_LLM_PROVIDER: "mock" }, "production"), /refused with APP_ENV=production/);
    assert.throws(() => llmConfigFromEnv({ COACH_LLM_PROVIDER: "anthropic" }, "dev"), OpenRouterConfigError);
  });

  it("openrouter needs the key and COACH_TEXT_MODEL; reads the optional names", () => {
    assert.throws(() => llmConfigFromEnv({ ...OR, OPENROUTER_API_KEY: "" }, "dev"), /OPENROUTER_API_KEY/);
    assert.throws(() => llmConfigFromEnv({ ...OR, COACH_TEXT_MODEL: "" }, "dev"), /COACH_TEXT_MODEL/);
    const cfg = llmConfigFromEnv(
      { ...OR, COACH_TEXT_FALLBACK_MODELS: "local-fake/b", COACH_OPENROUTER_PROVIDER_PREFS: '{"zdr":true}', COACH_MODEL_PRICES: '{"local-fake/text":{"prompt":0.1,"completion":0.5}}', COACH_PROMPT_CACHE: "off" },
      "dev",
    );
    if (cfg.provider !== "openrouter") return assert.fail("expected openrouter");
    assert.deepEqual(
      [cfg.settings.textFallbackModels, cfg.settings.providerPrefs, cfg.settings.prices, cfg.settings.promptCache, cfg.settings.timeoutMs],
      [["local-fake/b"], { zdr: true }, { "local-fake/text": { prompt: 0.1, completion: 0.5 } }, false, 60_000],
    );
    assert.throws(() => llmConfigFromEnv({ ...OR, COACH_MODEL_PRICES: "[1" }, "dev"), OpenRouterConfigError);
  });

  it("FIX-C D: COACH_TEXT_EFFORT (default low) is parsed strictly; a bad value refuses the boot, for the mock too", () => {
    const def = llmConfigFromEnv(OR, "dev");
    assert.equal(def.provider === "openrouter" && def.settings.effort, "low");
    const set = llmConfigFromEnv({ ...OR, COACH_TEXT_EFFORT: "minimal" }, "dev");
    assert.equal(set.provider === "openrouter" && set.settings.effort, "minimal");
    assert.throws(() => llmConfigFromEnv({ ...OR, COACH_TEXT_EFFORT: "fast" }, "dev"), /COACH_TEXT_EFFORT must be one of/);
    assert.throws(() => llmConfigFromEnv({ COACH_TEXT_EFFORT: "LOW!" }, "test"), OpenRouterConfigError);
  });

  it("OPENROUTER_BASE_URL only with APP_ENV dev or test", () => {
    const env = { ...OR, OPENROUTER_BASE_URL: "http://127.0.0.1:4713/api/v1" };
    for (const appEnv of ["dev", "test"] as const) {
      const cfg = llmConfigFromEnv(env, appEnv);
      assert.equal(cfg.provider === "openrouter" && cfg.settings.baseUrl, "http://127.0.0.1:4713/api/v1");
      assert.equal(cfg.baseUrlIgnored, false);
    }
    for (const appEnv of ["production", "local"] as const) {
      const cfg = llmConfigFromEnv(env, appEnv);
      assert.equal(cfg.provider === "openrouter" && cfg.settings.baseUrl, "https://openrouter.ai/api/v1");
      assert.equal(cfg.baseUrlIgnored, true);
    }
  });

  it("createWorkerLlm and describeLlm (no key in the description)", () => {
    assert.equal(createWorkerLlm(llmConfigFromEnv({}, "test")).name, "mock");
    const cfg = llmConfigFromEnv(OR, "production");
    assert.equal(createWorkerLlm(cfg).name, "openrouter");
    // FIX-C round 6: the reasoning budget (COACH_TEXT_REASONING_TOKENS, default 2000); 0 sends the effort form.
    assert.equal(describeLlm(cfg), "openrouter local-fake/text reasoning 2000 tokens");
    assert.equal(describeLlm(llmConfigFromEnv({ ...OR, COACH_TEXT_REASONING_TOKENS: "0" }, "test")), "openrouter local-fake/text effort low");
    assert.throws(() => llmConfigFromEnv({ ...OR, COACH_TEXT_REASONING_TOKENS: "lots" }, "test"), /COACH_TEXT_REASONING_TOKENS/);
    assert.ok(!describeLlm(cfg).includes("secret"));
    assert.equal(describeLlm(llmConfigFromEnv({ ...OR, OPENROUTER_BASE_URL: "http://127.0.0.1:4713/api/v1" }, "test")), "openrouter local-fake/text reasoning 2000 tokens (local base URL)");
  });
});
