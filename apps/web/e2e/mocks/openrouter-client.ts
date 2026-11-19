// The specs' handle on the local OpenRouter fake (./openrouter-server.ts). It runs on 4013 + E2E_PORT_OFFSET (4713 for
// P7); a QA project that wants the real client path (COACH_LLM_PROVIDER=openrouter) starts it as a webServer and gives
// the web the env below. Controls that would leak between parallel specs are keyed by `match` (a regex on the spec's
// own question) or by model.
//
// The model names here are local placeholders for the fake, never OpenRouter ids (no model id is written in code).
export const OPENROUTER_FAKE_PORT = 4013 + (Number(process.env.E2E_PORT_OFFSET ?? 0) || 0);
export const OPENROUTER_FAKE_URL = `http://127.0.0.1:${OPENROUTER_FAKE_PORT}`;
export const FAKE_CHAT_MODEL = "local-fake/coach-chat";
export const FAKE_TEXT_MODEL = "local-fake/coach-text";

/**
 * Env for a web or worker process that should talk to the fake through the real OpenRouter client. The web honours
 * OPENROUTER_BASE_URL only with test hooks on (APP_ENV dev|test + ALLOW_TEST_HOOKS=1), the worker only with APP_ENV
 * dev|test; the key is a local placeholder.
 */
export function openrouterFakeEnv(): Record<string, string> {
  return {
    COACH_LLM_PROVIDER: "openrouter",
    OPENROUTER_BASE_URL: `${OPENROUTER_FAKE_URL}/api/v1`,
    OPENROUTER_API_KEY: "sk-or-local-fake",
    COACH_CHAT_MODEL: FAKE_CHAT_MODEL,
    COACH_TEXT_MODEL: FAKE_TEXT_MODEL,
  };
}

export type FakeScenario =
  | "text-stream"
  | "text-no-cost"
  | "tool-calls-parallel"
  | "mid-stream-error"
  | "error-only-stream"
  | "refusal"
  | "max-tokens"
  | "stream-hang"
  | "http-429"
  | "http-429-long"
  | "http-402"
  | "http-401"
  | "http-403-moderation"
  | "http-408"
  | "http-502"
  | "http-503"
  | "capability-tools"
  | "capability-params"
  | "capability-response-format"
  | "json-structured"
  | "json-fenced"
  | "nonstream-error-200";

export type FakeRequest = {
  at: number;
  body: Record<string, unknown>;
  scenario: string;
  status: number;
  servedModel: string | null;
  aborted: boolean;
  closedAt: number | null;
};

async function call<T>(base: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`openrouter fake ${path} answered ${res.status}`);
  return (await res.json()) as T;
}

export function openrouterFakeAt(base: string) {
  return {
    /** The next `times` requests whose last user message matches `match` (and model, if given) get this fixture. */
    scenario: (name: FakeScenario, opts: { match?: string; model?: string; times?: number; content?: string } = {}) => call(base, "/__mock/scenario", { name, ...opts }),
    /** Emulate a model: down (fallback to the next of `models[]`), missing tools / structured output / reasoning, no cost. */
    model: (model: string, emu: { down?: boolean; noTools?: boolean; noStructured?: boolean; noReasoning?: boolean; omitCost?: boolean; price?: { prompt: number; completion: number }; clear?: boolean }) =>
      call(base, "/__mock/model", { model, ...emu }),
    config: (cfg: { chunkDelayMs?: number }) => call(base, "/__mock/config", cfg),
    state: () => call<{ requests: FakeRequest[]; scenarios: unknown[]; models: Record<string, unknown> }>(base, "/__mock/state"),
    reset: () => call(base, "/__mock/reset", {}),
    health: () => call<{ ok: boolean; fixtures: string[] }>(base, "/__health"),
  };
}

export const openrouterFake = openrouterFakeAt(OPENROUTER_FAKE_URL);
