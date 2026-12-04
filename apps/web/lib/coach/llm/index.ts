// The coach's LLM entry point (phase-07 plan §7.4, §7.11, §11.4; OpenRouter per interface-check §0). Callers use
// `getLlm()` and never import a provider directly.
//
// COACH_LLM_PROVIDER = openrouter | mock. Unset: `openrouter` in a production app, `mock` everywhere else (a local
// `next dev` or a test build works with no key). Refusals (unit-tested):
//   - `mock` when isProductionApp(): production never answers with scripted text;
//   - `openrouter` under PERF_AUTH_BYPASS=true: k6 and e2e can never spend real money.
// OPENROUTER_BASE_URL (the local fake server, e2e/mocks/openrouter-server.ts) is honoured only when testHooksEnabled()
// (APP_ENV dev|test + ALLOW_TEST_HOOKS=1); otherwise it is ignored with a warning. No model id is written here:
// COACH_CHAT_MODEL and COACH_TEXT_MODEL name them (examples only in .env.example). COACH_EFFORT (chat) and
// COACH_TEXT_EFFORT (hint wording) are the `reasoning.effort` every request sends (FIX-C D; default low).
import "server-only";
import {
  normaliseBaseUrl,
  OPENROUTER_DEFAULT_BASE_URL,
  OpenRouterConfigError,
  parseEffort,
  parseModelList,
  parsePositiveInt,
  parsePriceTable,
  parseProviderPrefs,
  parseSwitch,
} from "@repo/contracts/internal/openrouter";
import { testHooksEnabled } from "@/lib/env-server";
import { isProductionApp } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createMockProvider } from "./mock";
import { capabilityMap, createOpenRouterProvider } from "./openrouter";
import { LLM_PROVIDERS, LlmConfigError, type LlmProvider, type LlmProviderName, type OpenRouterSettings } from "./types";

export { cachedText, isMockFault, LlmConfigError, LlmError, MOCK_FAULTS } from "./types";
export type { LlmEvent, LlmFinal, LlmHints, LlmProvider, LlmRequest, LlmStream, LlmToolCall, LlmUsage, MockFault } from "./types";
export { capabilityMap };

type Env = Readonly<Record<string, string | undefined>>;

/** Per-attempt timeout of an OpenRouter request (plan §7.10: 30 s); the coach's deadlines (§7.4) are shorter. */
export const OPENROUTER_TIMEOUT_MS = 30_000;
export const COACH_MAX_TOKENS_DEFAULT = 1_500;
const COACH_MAX_TOKENS_LIMIT = 8_000;

export type LlmEnvOptions = { production: boolean; testHooks: boolean };

export type ResolvedLlmConfig =
  | { provider: "mock"; baseUrlIgnored: boolean }
  | { provider: "openrouter"; settings: OpenRouterSettings; baseUrlIgnored: boolean };

export function resolveProviderName(env: Env, opts: LlmEnvOptions): LlmProviderName {
  const raw = env.COACH_LLM_PROVIDER?.trim();
  const name: string = raw ? raw : opts.production ? "openrouter" : "mock";
  if (!(LLM_PROVIDERS as readonly string[]).includes(name)) throw new LlmConfigError(`COACH_LLM_PROVIDER must be one of ${LLM_PROVIDERS.join(", ")}`);
  if (name === "mock" && opts.production) throw new LlmConfigError("COACH_LLM_PROVIDER=mock is refused in a production app");
  if (name === "openrouter" && env.PERF_AUTH_BYPASS === "true") throw new LlmConfigError("COACH_LLM_PROVIDER=openrouter is refused under PERF_AUTH_BYPASS (perf and e2e runs use the mock)");
  return name as LlmProviderName;
}

/** The provider and its settings from env; throws `LlmConfigError` on anything missing or malformed. */
export function llmConfigFromEnv(env: Env, opts: LlmEnvOptions): ResolvedLlmConfig {
  const provider = resolveProviderName(env, opts);
  const overrideSet = Boolean(env.OPENROUTER_BASE_URL?.trim());
  const baseUrlIgnored = overrideSet && !opts.testHooks;
  if (provider === "mock") return { provider, baseUrlIgnored };
  try {
    const apiKey = env.OPENROUTER_API_KEY?.trim();
    if (!apiKey) throw new LlmConfigError("OPENROUTER_API_KEY is not set");
    const chatModel = env.COACH_CHAT_MODEL?.trim();
    if (!chatModel) throw new LlmConfigError("COACH_CHAT_MODEL is not set");
    const ttl = env.COACH_SYSTEM_CACHE_TTL?.trim() || "5m";
    if (ttl !== "5m" && ttl !== "1h") throw new LlmConfigError("COACH_SYSTEM_CACHE_TTL must be 5m or 1h");
    const settings: OpenRouterSettings = {
      apiKey,
      baseUrl: overrideSet && opts.testHooks ? normaliseBaseUrl(env.OPENROUTER_BASE_URL!.trim()) : OPENROUTER_DEFAULT_BASE_URL,
      chatModel,
      textModel: env.COACH_TEXT_MODEL?.trim() || null,
      chatFallbackModels: parseModelList(env.COACH_CHAT_FALLBACK_MODELS),
      textFallbackModels: parseModelList(env.COACH_TEXT_FALLBACK_MODELS),
      providerPrefs: parseProviderPrefs(env.COACH_OPENROUTER_PROVIDER_PREFS),
      prices: parsePriceTable(env.COACH_MODEL_PRICES),
      promptCache: parseSwitch("COACH_PROMPT_CACHE", env.COACH_PROMPT_CACHE, true),
      systemCacheTtl: ttl,
      effort: parseEffort(env.COACH_EFFORT, "low"),
      textEffort: parseEffort(env.COACH_TEXT_EFFORT, "low", "COACH_TEXT_EFFORT"),
      maxTokens: parsePositiveInt("COACH_MAX_TOKENS", env.COACH_MAX_TOKENS, COACH_MAX_TOKENS_DEFAULT, COACH_MAX_TOKENS_LIMIT),
      timeoutMs: OPENROUTER_TIMEOUT_MS,
    };
    return { provider, settings, baseUrlIgnored };
  } catch (error) {
    if (error instanceof OpenRouterConfigError) throw new LlmConfigError(error.message);
    throw error;
  }
}

let cached: { provider: LlmProvider; ttl: "5m" | "1h" } | null = null;

function currentEnvOptions(): LlmEnvOptions {
  return { production: isProductionApp(), testHooks: testHooksEnabled() };
}

/** The process's LLM provider (built once). Throws `LlmConfigError` when misconfigured: callers map it to a fallback. */
export function getLlm(): LlmProvider {
  if (cached) return cached.provider;
  const config = llmConfigFromEnv(process.env, currentEnvOptions());
  if (config.baseUrlIgnored) logger.warn("OPENROUTER_BASE_URL is set but test hooks are off: using the real OpenRouter base URL");
  cached =
    config.provider === "mock"
      ? { provider: createMockProvider(), ttl: "5m" }
      : { provider: createOpenRouterProvider(config.settings), ttl: config.settings.systemCacheTtl };
  return cached.provider;
}

/** COACH_SYSTEM_CACHE_TTL (D21) for the system prompt's cache marker (`cachedText(SYSTEM_V1, systemCacheTtl())`). */
export function systemCacheTtl(): "5m" | "1h" {
  getLlm();
  return cached?.ttl ?? "5m";
}

/** Tests only: forget the built provider and the capability map so the next `getLlm()` reads env again. */
export function resetLlmForTests(): void {
  cached = null;
  capabilityMap.clear();
}
