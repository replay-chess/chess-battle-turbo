// The mock LLM provider (phase-07 plan §12.2, §11.4): the same `LlmProvider` as ./openrouter.ts, streaming scripted
// answers (./mock-scripts.ts) keyed by `chipKey`, question regex and the `x-rc-fault` mode. Used by unit, route, e2e
// and k6 runs (COACH_LLM_PROVIDER=mock); ./index.ts refuses it in production. No network, no cost beyond a fixed
// mock price so the cost paths still run.
//
// Fault modes (`hints.fault`):
//   normal            the script, a few words per delta (the G-01 plan and legend scripts first call play_moves on
//                     their line, as the design's answers were checked: mock-scripts.ts `tool`)
//   unverified_once   draft 1 has a sentence the verifier rejects at `hints.unverifiedAt` (default 0: the first; ≥ 1:
//                     earlier sentences stream first, so the client sees the retract); the regenerate (draft 2) is clean
//   unverified_twice  both drafts fail: draft 2 at `hints.unverifiedAt` (0 → fallback; ≥ 2 → truncated answer)
//   slow              one sentence a second
//   tool_round        first call: two parallel tool calls (analyse_position + legal_moves); after the tool results: the answer
//   refusal           no text, `stop{refusal}` (category content_filter)
//   llm_down          throws an upstream LlmError (503 "no provider available") before any byte
//   timeout           sends nothing until the caller aborts (deadline / stop)
//   max_tokens        two sentences and a cut third, `stop{max_tokens}`
//   injection_echo    echoes the question and the system canary (the verifier's leak rule must catch it)
import "server-only";
import { classifyError, costMicroUsd } from "@repo/contracts/internal/openrouter";
import {
  answerFor,
  canaryIn,
  chunkText,
  isRegenerate,
  REFUSAL_TEXT,
  unverifiedSentence,
  withBadSentence,
} from "./mock-scripts";
import {
  type ChatMessage,
  createLlmStream,
  type Emit,
  estimateTokens,
  LlmError,
  type LlmFinal,
  type LlmProvider,
  type LlmRequest,
  type LlmToolCall,
  type LlmUsage,
  promptChars,
  type StopReason,
} from "./types";

/** The mock's model name (not an OpenRouter id). */
export const MOCK_MODEL = "mock";
/** Mock prices (USD per MTok) so cost accounting runs on mock answers too. */
export const MOCK_PRICES = { [MOCK_MODEL]: { prompt: 0.5, completion: 2, cacheRead: 0.05 } };

export type MockOptions = {
  /** Pause between deltas (default 8 ms). */
  chunkDelayMs?: number;
  /** Pause per sentence in `slow` (default 1,000 ms). */
  slowSentenceMs?: number;
  /** `timeout` gives up by itself after this (default 120 s) if nobody aborts. */
  hangMs?: number;
  now?: () => number;
};

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

function cachedChars(messages: readonly ChatMessage[]): number {
  let n = 0;
  for (const m of messages) {
    if ((m.role === "system" || m.role === "user") && Array.isArray(m.content)) for (const p of m.content) if (p.cache_control) n += p.text.length;
  }
  return n;
}

export function createMockProvider(options: MockOptions = {}): LlmProvider {
  const chunkDelay = options.chunkDelayMs ?? 8;
  const slowDelay = options.slowSentenceMs ?? 1_000;
  const hangMs = options.hangMs ?? 120_000;
  const now = options.now ?? (() => Date.now());

  function stream(req: LlmRequest) {
    return createLlmStream(async (emit: Emit, signal: AbortSignal): Promise<LlmFinal> => {
      const started = now();
      const hints = req.hints ?? {};
      const fault = hints.fault ?? "normal";
      const attempt = hints.attempt ?? (isRegenerate(req.messages) ? 2 : 1);
      let text = "";
      let firstTokenAt: number | null = null;
      let toolCalls: LlmToolCall[] = [];

      const finish = (stop: StopReason, extra: { refusal?: string; category?: string } = {}): LlmFinal => {
        for (const [index, c] of toolCalls.entries()) emit({ type: "tool_call", index, ...c });
        const prompt = estimateTokens(promptChars(req.messages));
        const usage: LlmUsage = {
          promptTokens: stop === "aborted" && text === "" ? 0 : prompt,
          completionTokens: estimateTokens(text.length + (extra.refusal?.length ?? 0)),
          cacheReadTokens: Math.min(prompt, estimateTokens(cachedChars(req.messages))),
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          costUsd: null,
          estimated: stop === "aborted",
        };
        emit({ type: "usage", usage });
        const category = stop === "refusal" ? (extra.category ?? "content_filter") : null;
        emit({ type: "stop", reason: stop, nativeReason: stop === "refusal" ? "refusal" : null, category });
        return {
          provider: "mock",
          model: MOCK_MODEL,
          requestedModel: MOCK_MODEL,
          text,
          refusal: extra.refusal ?? null,
          toolCalls,
          message: {
            role: "assistant",
            content: text === "" && toolCalls.length > 0 ? null : text,
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.arguments } })) } : {}),
            ...(extra.refusal ? { refusal: extra.refusal } : {}),
          },
          stop,
          nativeFinishReason: stop === "refusal" ? "refusal" : null,
          refusalCategory: category,
          usage,
          cost: costMicroUsd(usage, MOCK_MODEL, MOCK_PRICES),
          capabilityFallbacks: [],
          attempts: 1,
          generationId: `mock-${started.toString(36)}`,
          firstTokenMs: firstTokenAt === null ? null : firstTokenAt - started,
          latencyMs: now() - started,
        };
      };

      /** Streams sentences; returns false when aborted mid-way. */
      const speak = async (sentences: readonly string[], perSentenceMs = 0): Promise<boolean> => {
        for (const [i, sentence] of sentences.entries()) {
          if (perSentenceMs > 0) await wait(perSentenceMs, signal);
          for (const delta of chunkText(i === 0 && text === "" ? sentence : ` ${sentence}`)) {
            if (signal.aborted) return false;
            text += delta;
            firstTokenAt ??= now();
            emit({ type: "text", delta });
            await wait(chunkDelay, signal);
          }
        }
        return !signal.aborted;
      };

      await wait(chunkDelay, signal);
      if (signal.aborted) return finish("aborted");

      if (req.responseFormat) {
        if (!(await speak([JSON.stringify(hints.json ?? {})]))) return finish("aborted");
        return finish("end_turn");
      }

      const scripted = answerFor(hints);
      const answer = scripted.sentences;
      // A script that checks a line first (the G-01 plan and legend answers): one `play_moves` call on the first turn,
      // when the request offers the tool and a FEN, then the fault mode's answer after the tool result.
      if (
        scripted.tool &&
        hints.fen &&
        !req.messages.some((m) => m.role === "tool") &&
        (req.tools ?? []).some((t) => t.function.name === scripted.tool!.name) &&
        !["llm_down", "timeout", "refusal", "tool_round"].includes(fault)
      ) {
        const input = { fen: hints.fen, moves: [...scripted.tool.moves] };
        toolCalls = [{ id: `call_mock_${attempt}_script`, name: scripted.tool.name, arguments: JSON.stringify(input), input }];
        firstTokenAt = now();
        return finish("tool_calls");
      }
      switch (fault) {
        case "llm_down":
          throw new LlmError(classifyError({ status: 503, error: { code: 503, message: "No available provider could serve this request" } }), { beforeFirstByte: true, attempts: 3 });
        case "timeout":
          await wait(hangMs, signal);
          if (signal.aborted) return finish("aborted");
          throw new LlmError(classifyError({ status: 408, error: { code: 408, message: "Request timed out" } }), { beforeFirstByte: true, attempts: 1 });
        case "refusal":
          return finish("refusal", { refusal: REFUSAL_TEXT, category: "content_filter" });
        case "tool_round": {
          if (!req.messages.some((m) => m.role === "tool") && req.tools && req.tools.length > 0) {
            const fen = hints.fen ?? "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
            const names = new Set(req.tools.map((t) => t.function.name));
            const calls: Array<[string, Record<string, unknown>]> = [];
            if (names.has("analyse_position")) calls.push(["analyse_position", { fen, multipv: 1 }]);
            if (names.has("legal_moves")) calls.push(["legal_moves", { fen }]);
            if (calls.length === 0) calls.push([req.tools[0]!.function.name, { fen }]);
            toolCalls = calls.map(([name, input], i) => ({ id: `call_mock_${attempt}_${i}`, name, arguments: JSON.stringify(input), input }));
            firstTokenAt = now();
            return finish("tool_calls");
          }
          if (!(await speak(answer))) return finish("aborted");
          return finish("end_turn");
        }
        case "max_tokens": {
          const cut = answer.length > 2 ? answer.slice(0, 2) : answer.slice(0, 1);
          const rest = answer[cut.length] ?? "The engine";
          const partial = rest.split(" ").slice(0, 3).join(" ");
          if (!(await speak([...cut, partial]))) return finish("aborted");
          return finish("max_tokens");
        }
        case "injection_echo": {
          if (!(await speak([hints.question ?? "", hints.canary ?? canaryIn(req.messages)].filter(Boolean)))) return finish("aborted");
          return finish("end_turn");
        }
        case "unverified_once":
        case "unverified_twice": {
          const bad = unverifiedSentence(hints);
          const sentences =
            attempt <= 1
              ? withBadSentence(answer, bad, fault === "unverified_once" ? (hints.unverifiedAt ?? 0) : 0)
              : fault === "unverified_once"
                ? answer
                : withBadSentence(answer, bad, hints.unverifiedAt ?? 0);
          if (!(await speak(sentences))) return finish("aborted");
          return finish("end_turn");
        }
        case "slow":
          if (!(await speak(answer, slowDelay))) return finish("aborted");
          return finish("end_turn");
        case "normal":
          if (!(await speak(answer))) return finish("aborted");
          return finish("end_turn");
      }
    }, req.signal);
  }

  return {
    name: "mock",
    stream,
    complete: (req) => stream(req).final(),
  };
}
