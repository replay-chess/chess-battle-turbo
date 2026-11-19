// The worker's mock LLM for REVIEW_TEXT (phase-07 plan §12.2): answers with the JSON value the job passes in
// `req.mock.answer` (for example its own verified template text, so a mock run earns READY on real analysis rows),
// through the same interpretation as the OpenRouter client, so every outcome the job handles is reachable:
//
//   normal           the answer, as structured output
//   invalid_json     prose with no JSON                      → outcome invalid_json
//   schema_mismatch  `{}`                                    → outcome schema_mismatch (zod issues listed)
//   refusal          a refusal                               → outcome refusal
//   llm_down         throws an upstream LlmError (503)       → the job retries, then FALLBACK
//   max_tokens       the JSON cut halfway, finish `length`   → outcome max_tokens
//   no_structured    the answer inside a ```json fence, reported as a structured-output capability fallback
//
// ./index.ts refuses the mock when APP_ENV=production.
import { classifyError, costMicroUsd, toTokenUsage } from "@repo/contracts/internal/openrouter";
import { interpret, type JsonRequest, type JsonResult, LlmError, type WorkerLlm } from "./openrouter";

export const WORKER_MOCK_MODEL = "mock";
const MOCK_PRICES = { [WORKER_MOCK_MODEL]: { prompt: 0.1, completion: 0.5 } };

function chars(req: JsonRequest<unknown>): number {
  let n = req.system.length;
  for (const m of req.messages) n += typeof m.content === "string" ? m.content.length : Array.isArray(m.content) ? m.content.reduce((s, p) => s + p.text.length, 0) : 0;
  return n;
}

export function createMockTextClient(): WorkerLlm {
  return {
    name: "mock",
    async completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
      const started = Date.now();
      const fault = req.mock?.fault ?? "normal";
      if (fault === "llm_down") throw new LlmError(classifyError({ status: 503, error: { code: 503, message: "No available provider could serve this request" } }), { attempts: 3 });
      const answer = JSON.stringify(req.mock?.answer ?? {});
      let text: string;
      let finish = "stop";
      let refusal: string | null = null;
      switch (fault) {
        case "invalid_json":
          text = "I reviewed the game and the key moments look instructive.";
          break;
        case "schema_mismatch":
          text = "{}";
          break;
        case "refusal":
          text = "";
          refusal = "I can’t help with that.";
          finish = "content_filter";
          break;
        case "max_tokens":
          text = answer.slice(0, Math.max(1, Math.floor(answer.length / 2)));
          finish = "length";
          break;
        case "no_structured":
          text = `Here is the review:\n\`\`\`json\n${answer}\n\`\`\``;
          break;
        default:
          text = answer;
      }
      const promptTokens = Math.ceil(chars(req as JsonRequest<unknown>) / 4);
      const usage = { ...toTokenUsage({ prompt_tokens: promptTokens, completion_tokens: Math.ceil(text.length / 4) }), cacheReadTokens: Math.ceil(req.system.length / 4) };
      const result = interpret(req.schema, text, finish, refusal);
      return {
        provider: "mock",
        ...result,
        raw: text,
        model: WORKER_MOCK_MODEL,
        requestedModel: WORKER_MOCK_MODEL,
        usage,
        cost: costMicroUsd(usage, WORKER_MOCK_MODEL, MOCK_PRICES),
        capabilityFallbacks: fault === "no_structured" ? ["structured_output"] : [],
        attempts: 1,
        finishReason: finish,
        nativeFinishReason: finish === "content_filter" ? "refusal" : finish,
        refusalCategory: result.outcome === "refusal" ? "content_filter" : null,
        generationId: `mock-${started.toString(36)}`,
        latencyMs: Date.now() - started,
      };
    },
  };
}
