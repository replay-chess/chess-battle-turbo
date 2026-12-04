// The worker's LLM entry point for REVIEW_TEXT (phase-07 plan §7.8, §7.11, §8.8; OpenRouter per interface-check §0).
// `src/config/env.ts` (P7-E) calls `llmConfigFromEnv(process.env, appEnv)` at boot, so a misconfiguration fails the
// boot with the other env errors, and `createWorkerLlm(config)` builds the client the REVIEW_TEXT handler receives.
//
// COACH_LLM_PROVIDER = openrouter | mock. Unset: `openrouter` with APP_ENV=production, else `mock`. `mock` is refused
// with APP_ENV=production. OPENROUTER_BASE_URL (the local fake server) is honoured only with APP_ENV dev or test;
// elsewhere it is ignored and reported (`baseUrlIgnored`). COACH_TEXT_MODEL names the model (no id is written here).
// COACH_TEXT_EFFORT (FIX-C D; default low; none|minimal|low|medium|high|xhigh|max) is the `reasoning.effort` every
// request sends; a bad value fails the boot (validated for the mock too, so a typo shows before the switch to openrouter).
import {
  normaliseBaseUrl,
  OPENROUTER_DEFAULT_BASE_URL,
  OpenRouterConfigError,
  parseEffort,
  parseModelList,
  parsePriceTable,
  parseProviderPrefs,
  parseSwitch,
} from "@repo/contracts/internal/openrouter";
import { createMockTextClient } from "./mock";
import { createOpenRouterTextClient, WORKER_LLM_TIMEOUT_MS, type WorkerLlm, type WorkerOpenRouterSettings } from "./openrouter";

export { capabilityMap, interpret, LlmError, responseSchema, TEXT_MAX_TOKENS_DEFAULT, WORKER_MOCK_FAULTS } from "./openrouter";
export type { JsonOutcome, JsonRequest, JsonResult, WorkerLlm, WorkerLlmProviderName, WorkerMockFault } from "./openrouter";
export { OpenRouterConfigError };

type Env = Readonly<Record<string, string | undefined>>;
/** COACH_TEXT_EFFORT when unset (FIX-C D). */
export const TEXT_EFFORT_DEFAULT = "low" as const;
/**
 * COACH_TEXT_REASONING_TOKENS when unset (FIX-C round 6): the reasoning budget of a review-text call, added to the
 * answer's own 2000 tokens (a 4000-token request; one budget retry at 8000). 0 sends the effort form instead.
 */
export const TEXT_REASONING_TOKENS_DEFAULT = 2_000;

function parseReasoningTokens(raw: string | undefined): number {
  const t = raw?.trim();
  if (!t) return TEXT_REASONING_TOKENS_DEFAULT;
  const n = Number(t);
  if (!Number.isInteger(n) || n < 0 || n > 16_000) throw new OpenRouterConfigError("COACH_TEXT_REASONING_TOKENS must be an integer 0-16000");
  return n;
}
export type WorkerAppEnv = "dev" | "production" | "test" | "local";

export type WorkerLlmConfig =
  | { provider: "mock"; baseUrlIgnored: boolean }
  | { provider: "openrouter"; settings: WorkerOpenRouterSettings; baseUrlIgnored: boolean };

export function llmConfigFromEnv(env: Env, appEnv: WorkerAppEnv): WorkerLlmConfig {
  const raw = env.COACH_LLM_PROVIDER?.trim();
  const provider = raw ? raw : appEnv === "production" ? "openrouter" : "mock";
  if (provider !== "openrouter" && provider !== "mock") throw new OpenRouterConfigError("COACH_LLM_PROVIDER must be one of openrouter, mock");
  if (provider === "mock" && appEnv === "production") throw new OpenRouterConfigError("COACH_LLM_PROVIDER=mock is refused with APP_ENV=production");
  const effort = parseEffort(env.COACH_TEXT_EFFORT, TEXT_EFFORT_DEFAULT, "COACH_TEXT_EFFORT");
  const reasoningTokens = parseReasoningTokens(env.COACH_TEXT_REASONING_TOKENS);
  const overrideSet = Boolean(env.OPENROUTER_BASE_URL?.trim());
  const overrideAllowed = appEnv === "dev" || appEnv === "test";
  const baseUrlIgnored = overrideSet && !overrideAllowed;
  if (provider === "mock") return { provider, baseUrlIgnored };
  const apiKey = env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) throw new OpenRouterConfigError("OPENROUTER_API_KEY is not set");
  const textModel = env.COACH_TEXT_MODEL?.trim();
  if (!textModel) throw new OpenRouterConfigError("COACH_TEXT_MODEL is not set");
  return {
    provider,
    baseUrlIgnored,
    settings: {
      apiKey,
      baseUrl: overrideSet && overrideAllowed ? normaliseBaseUrl(env.OPENROUTER_BASE_URL!.trim()) : OPENROUTER_DEFAULT_BASE_URL,
      textModel,
      textFallbackModels: parseModelList(env.COACH_TEXT_FALLBACK_MODELS),
      providerPrefs: parseProviderPrefs(env.COACH_OPENROUTER_PROVIDER_PREFS),
      prices: parsePriceTable(env.COACH_MODEL_PRICES),
      promptCache: parseSwitch("COACH_PROMPT_CACHE", env.COACH_PROMPT_CACHE, true),
      effort,
      reasoningTokens,
      timeoutMs: WORKER_LLM_TIMEOUT_MS,
    },
  };
}

export function createWorkerLlm(config: WorkerLlmConfig): WorkerLlm {
  return config.provider === "mock" ? createMockTextClient() : createOpenRouterTextClient(config.settings);
}

/** For the boot log: provider and model only, never the key. */
export function describeLlm(config: WorkerLlmConfig): string {
  return config.provider === "mock" ? "mock" : `openrouter ${config.settings.textModel} ${config.settings.reasoningTokens ? `reasoning ${config.settings.reasoningTokens} tokens` : `effort ${config.settings.effort}`}${config.settings.baseUrl === OPENROUTER_DEFAULT_BASE_URL ? "" : " (local base URL)"}`;
}
