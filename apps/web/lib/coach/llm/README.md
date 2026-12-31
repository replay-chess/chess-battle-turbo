# Coach LLM layer (OpenRouter)

Phase 7 (AI coach). The owner's decision of 2026-11-17 replaces the plan's Anthropic layer with **OpenRouter's
OpenAI-compatible chat completions API** ("we will configure any model that we want"). This README replaces the plan's
D1 Anthropic README: it records the request and response shapes the code relies on, checked against
openrouter.ai/docs on 2026-11-18 (API reference: streaming, errors; features: tool calling, structured outputs, prompt
caching, provider routing, model fallbacks, reasoning tokens; usage accounting). No model id is written in code, tests
or this file: `COACH_CHAT_MODEL` and `COACH_TEXT_MODEL` name them (examples only in `apps/web/.env.example`).

| File | What |
|---|---|
| `packages/contracts/src/internal/openrouter.ts` | zod wire schemas, `costMicroUsd`, `classifyError`, capability detection / stripping, env parsers (shared with the worker) |
| `types.ts` | `LlmProvider`, `LlmStream` (async iterator of `text` / `tool_call` / `usage` / `stop` + `final()`), `LlmError`, `cachedText()` |
| `openrouter.ts` | the fetch client (server-only), retries, capability fallback, abort |
| `mock.ts`, `mock-scripts.ts` | the scripted provider (`COACH_LLM_PROVIDER=mock`) and the answers it shares with the fake server |
| `index.ts` | `getLlm()`, provider selection and refusals, env |
| `apps/analysis-worker/src/llm/*` | the worker's non-streaming structured-output client for `REVIEW_TEXT` |
| `apps/web/e2e/mocks/openrouter-server.ts` | a local OpenRouter (default port 4013 + `E2E_PORT_OFFSET`, 4713 for P7) replaying `e2e/mocks/openrouter/*.json` |

## Using it

```ts
import { cachedText, getLlm, systemCacheTtl } from "@/lib/coach/llm";

const stream = getLlm().stream({
  purpose: "chat",                                   // COACH_CHAT_MODEL (+ COACH_CHAT_FALLBACK_MODELS)
  messages: [
    { role: "system", content: [cachedText(SYSTEM_V1, systemCacheTtl())] },
    { role: "user", content: [cachedText(gameFacts), { type: "text", text: turnFactsAndQuestion }] },
  ],
  tools: COACH_TOOLS,                                 // OpenAI function tools; dropped automatically if the model has none
  reasoningContinuity: flags.coachReasoning,          // keep reasoning_details across tool rounds (the effort is always sent)
  signal: stop.signal,                                // client gone, beacon, deadline
  hints: { chipKey, question, fault, grounded },      // the mock reads these; never sent to OpenRouter
});
for await (const ev of stream) { /* text → splitter → verifier; tool_call; usage; stop */ }
const done = await stream.final();                    // done.message is appended UNCHANGED in a tool loop
```

`final()`: `model` (served; with fallbacks it can differ from `requestedModel`), `text`, `refusal`, `toolCalls`,
`message`, `stop` (`end_turn | tool_calls | max_tokens | refusal | aborted`), `refusalCategory`, `usage`
(`promptTokens`, `completionTokens`, `cacheReadTokens`, `cacheWriteTokens`, `reasoningTokens`, `costUsd`, `estimated`),
`cost` (`{microUsd, source: usage | price | unknown}`), `capabilityFallbacks`, `attempts`, `generationId`,
`firstTokenMs`, `latencyMs`, and (FIX-C D, additive, optional in the type) `requestedEffort`, `effort` (sent on the
answering request; null = without `reasoning`), `effortFallbacks` (`{from, to, reason: remembered | rejected |
max_tokens_no_content}[]`), `emptyRetry`, `emptyReason` (`max_tokens_no_content`: the call ended with no content
because every `max_tokens` went to reasoning, after the one lowered retry; `stop` is `max_tokens`, `text` empty). Failures throw `LlmError {kind, status, retryable, beforeFirstByte, retryAfterSec}`;
aborts never throw.

## Request (POST `{OPENROUTER_BASE_URL or https://openrouter.ai/api/v1}/chat/completions`)

```jsonc
{
  "model": "<COACH_CHAT_MODEL>",
  "models": ["<COACH_CHAT_MODEL>", "<fallback>", "..."],   // only when fallbacks are set; tried in order, the answering one is billed
  "messages": [
    { "role": "system", "content": [{ "type": "text", "text": "...", "cache_control": { "type": "ephemeral", "ttl": "1h" } }] },
    { "role": "user", "content": [{ "type": "text", "text": "...", "cache_control": { "type": "ephemeral" } }, { "type": "text", "text": "..." }] },
    { "role": "assistant", "content": null, "tool_calls": [{ "id": "call_…", "type": "function", "function": { "name": "analyse_position", "arguments": "{…}" } }], "reasoning_details": [] },
    { "role": "tool", "tool_call_id": "call_…", "content": "…" }
  ],
  "stream": true,
  "max_tokens": 1500,                                    // COACH_MAX_TOKENS (worker: 2000)
  "tools": [{ "type": "function", "function": { "name": "…", "description": "…", "parameters": { /* JSON schema */ }, "strict": true } }],
  "tool_choice": "auto",
  "parallel_tool_calls": true,
  "response_format": { "type": "json_schema", "json_schema": { "name": "review_text", "strict": true, "schema": { } } },
  "reasoning": { "effort": "low" },                      // ALWAYS (FIX-C D): COACH_EFFORT for chat, COACH_TEXT_EFFORT for text
  "provider": { "require_parameters": true }             // + COACH_OPENROUTER_PROVIDER_PREFS; require_parameters is added with tools / response_format
}
```

- Headers: `Authorization: Bearer <OPENROUTER_API_KEY>`, `Content-Type: application/json`.
- Not sent: `temperature`, `top_p`, `usage: {include: true}` (deprecated: usage is always returned), app-attribution headers.
- `cache_control` on content parts: providers with explicit caching use it (at most 4 breakpoints on some); providers
  that cache automatically ignore it. `ttl: "1h"` only where supported; default 5 minutes. `COACH_PROMPT_CACHE=off`
  strips the markers.

## Streaming response (SSE)

```
: OPENROUTER PROCESSING                                    ← keep-alive comment, never JSON-parsed

data: {"id":"gen-…","object":"chat.completion.chunk","created":…,"model":"<served>","provider":"…","choices":[{"index":0,"delta":{"role":"assistant","content":"Qd2 doesn’t "},"finish_reason":null,"native_finish_reason":null}]}

data: {"id":"gen-…","choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call_…","type":"function","function":{"name":"square_facts","arguments":"{\"fe"}}]},"finish_reason":null}]}

data: {"id":"gen-…","choices":[{"index":0,"delta":{"content":""},"finish_reason":"stop","native_finish_reason":"stop"}]}

data: {"id":"gen-…","choices":[{"index":0,"delta":{"content":""},"finish_reason":"stop","native_finish_reason":"stop"}],"usage":{"prompt_tokens":2431,"completion_tokens":74,"total_tokens":2505,"cost":0.0012,"prompt_tokens_details":{"cached_tokens":2048,"cache_write_tokens":0},"completion_tokens_details":{"reasoning_tokens":0}}}

data: [DONE]
```

- The generation id is also the `x-generation-id` response header.
- Tool calls stream as fragments keyed by `index`: `id`, `type` and `function.name` come once, `function.arguments`
  in pieces (parallel calls interleave). `finish_reason: "tool_calls"`.
- The **usage chunk** is the last before `[DONE]`; it repeats `finish_reason` on an empty delta (the first
  `finish_reason` is the terminal one). `usage.cost` is in credits (1 credit = 1 USD) and can be absent: then
  `COACH_MODEL_PRICES` (USD per MTok: `prompt`, `completion`, optional `cacheRead`, `cacheWrite`) prices the tokens,
  else the call is charged at `UNKNOWN_MODEL_PRICE` ($15 / $75 per MTok) with source `unknown` (P7-R34: an unpriced
  call is never free; the caller logs `coach.cost_unknown`; it never blocks).
  `prompt_tokens` includes cached reads and writes.
- **Mid-stream error** (HTTP status already 200):
  `data: {"id":"gen-…","object":"chat.completion.chunk","error":{"code":502,"message":"Provider disconnected unexpectedly"},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}`
  then the stream ends (no `[DONE]`). It can be the only event.
- Refusal: `delta.refusal` text and/or `finish_reason: "content_filter"`; `native_finish_reason` carries the provider's
  reason (stored as `coach_refusal.category`). `finish_reason: "length"` = cut by `max_tokens`.

## Non-streaming response

`{"id","model","provider","object":"chat.completion","created","choices":[{"index":0,"message":{"role":"assistant","content":"…","refusal":null,"tool_calls":[…]},"finish_reason","native_finish_reason"}],"usage":{…}}`.
A request that fails after the provider accepted it answers **200 with `error` and no `choices`**.

## Errors

Before the response is committed: HTTP status = `error.code`, body `{"error":{"code":429,"message":"…","metadata":{…}}}`.

| Status | Meaning | `classifyError` kind | Client behaviour |
|---|---|---|---|
| 400 | invalid request / parameter | `bad_request`, or `capability` when it says tools / response_format / cache_control / reasoning is unsupported | capability: mark off for the model, retry once without it |
| 401 | bad or missing key | `auth` | throw (Sentry error, `fallback{upstream}`) |
| 402 | out of credits | `credits` | throw (`fallback{paused}` + Sentry `coach.openrouter_credits`) |
| 403 | key forbidden, or a moderation flag (`metadata.reasons`, `flagged_input`) | `auth` (`moderated: true`) | moderation → a refusal (`category: moderation`) |
| 404 | "No endpoints found that support tool use" / "… can handle the requested parameters" | `capability` (tools / unnamed) | unnamed: drop reasoning, then structured output, then tools |
| 408 | timeout | `upstream` | retried |
| 429 | rate limited (`Retry-After`) | `rate_limited` | retried when `Retry-After` ≤ 2 s |
| 502 | model down / invalid answer | `upstream` | retried |
| 503 | no provider meets the routing requirements | `upstream` | retried |

Retries: at most 2, only before the first content byte (300 ms, 900 ms, or `Retry-After`). After the first byte an
error is thrown with `beforeFirstByte: false` and the caller keeps its verified sentences (plan §7.4).

## Capabilities

The chosen model may lack tools, structured output, caching or reasoning. Detection is per request (the errors above)
or from `GET /models` `supported_parameters` (`CapabilityMap.learnFromMetadata`). A missing capability is remembered for
the process lifetime (`capabilityMap`) and later requests go without it at once; `final().capabilityFallbacks` says
what was dropped. Without tools the coach answers from the facts (the what-if pre-run still runs server-side); without
structured output the schema goes into a JSON-only system instruction and `extractJson` + zod read the answer; both
degrade exactly as the plan's fallback paths (engine best line, template text). Capability failures are never shown
to the member.

## Reasoning effort (FIX-C D)

Every request carries `reasoning: {effort}`: `COACH_EFFORT` for chat, `COACH_TEXT_EFFORT` for text (hint wording here,
REVIEW_TEXT in the worker), default `low`. Measured on OpenRouter (2026-12): without any reasoning setting, models that
reason by default can spend the whole `max_tokens` on reasoning and return no content; some models ignore the low
values and reason anyway; some reject a value (HTTP 400 for `none`). `EffortPlan` (contracts) handles one call:

- **A rejected value** (a 400 naming the effort, or a bare 400 on a value this model never answered with: one guess)
  → retry before the first byte with the next value up (`none < minimal < low < medium < high < xhigh < max`), at most
  2 steps, then without `reasoning`. The rejection is remembered for the process (`CapabilityMap.markEffortRejected`,
  keyed by the model the error names, else the requested one; a guess only once the stepped retry answers), so the
  next request of that model goes straight to the accepted value (`effortFallbacks: [{reason: "remembered"}]`).
- **Reasoning unsupported** (a 400/404 saying so, no value named) → `reasoning` dropped and marked off for the model
  (`capabilityFallbacks: ["reasoning"]`). An unnamed "requested parameters" error drops structured output first, then
  reasoning, then tools (reasoning used to go first; an explicit effort is what keeps a reasoning model answering).
- **No content at `max_tokens`** (finish `length`, empty text, no tool call) → ONE retry at the lowest value under the
  one used that the model is not known to reject (usually `none`), before anything is emitted (the member only sees the
  latency). Both calls are billed: `usage` and `cost` are their sum. A second empty answer (or no lower value, or the
  retry failing before any output) ends the call with `stop: max_tokens`, empty text and `emptyReason:
  "max_tokens_no_content"`; the ask pipeline maps that to `fallback{unverified}`.
- **Continuity**: `reasoningContinuity: true` (the `coach-reasoning` flag) sends the assistant turns' `reasoning_details`
  / `reasoning` back unchanged in a tool loop (plan D14); otherwise they are stripped from the request (fewer input
  tokens). Keep it on for a model that needs its reasoning back after a tool call.
- **Log**: one `coach.llm_call` line per call through `@/lib/logger` (server only, never sent to the client): purpose,
  outcome, `requested_model`, `served_model`, `effort_requested`, `effort_sent`, `effort_fallbacks`,
  `capability_fallbacks`, `empty_retry`, `empty_reason`, stop, attempts, token counts, latency. No text, no key.

## Abort

`fetch(..., {signal})`; the SSE reader is cancelled in `finally`. The connection closes within milliseconds (tested
≤ 200 ms against the fake). OpenRouter stops generation and billing for providers that support cancellation; others
bill the full answer. The stream ends with `stop{aborted}` and the usage so far: OpenRouter's usage chunk never comes
after an abort, so tokens are estimated (`usage.estimated: true`, ≈ 4 characters a token; the prompt counts once the
provider answered) and priced from `COACH_MODEL_PRICES`.

## Environment

| Name | Where | Notes |
|---|---|---|
| `COACH_LLM_PROVIDER` | web, worker | `openrouter` \| `mock`; unset → `openrouter` in production, `mock` elsewhere. `mock` refused in production; web `openrouter` refused under `PERF_AUTH_BYPASS=true` |
| `OPENROUTER_API_KEY` | web, worker | server-only, never `NEXT_PUBLIC_*`; one key per environment with a credit limit |
| `OPENROUTER_BASE_URL` | web, worker | the local fake only: honoured when `testHooksEnabled()` (web) / `APP_ENV` dev\|test (worker) |
| `COACH_CHAT_MODEL`, `COACH_CHAT_FALLBACK_MODELS` | web | any OpenRouter model id; fallbacks as a comma list |
| `COACH_TEXT_MODEL`, `COACH_TEXT_FALLBACK_MODELS` | worker, web (hint wording) | |
| `COACH_OPENROUTER_PROVIDER_PREFS` | web, worker | JSON `provider` object (`order`, `only`, `ignore`, `sort`, `data_collection`, `zdr`, `max_price`, …) |
| `COACH_MODEL_PRICES` | web, worker | JSON price fallback, USD per MTok |
| `COACH_PROMPT_CACHE` | web, worker | `on` (default) \| `off` |
| `COACH_SYSTEM_CACHE_TTL` | web | `5m` (default) \| `1h` (D21) |
| `COACH_EFFORT` | web | `reasoning.effort` of every chat request (always sent, FIX-C D): `max`, `xhigh`, `high`, `medium`, `low` (default), `minimal`, `none` |
| `COACH_TEXT_EFFORT` | worker, web (hint wording) | `reasoning.effort` of every text request (REVIEW_TEXT, hint wording); same values, default `low`; a bad value fails the worker boot (with REVIEW_LLM_TEXT on) and the web's `getLlm()` |
| `COACH_MAX_TOKENS` | web | default 1500 (the worker's REVIEW_TEXT uses 2000); reasoning tokens count against it |
| flag `coach-reasoning` | web (PostHog) | reasoning continuity in the tool loop (`reasoningContinuity`), not the effort |
