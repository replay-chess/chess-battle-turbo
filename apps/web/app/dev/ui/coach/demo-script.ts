// The scripted in-memory transport of /dev/ui/coach (phase-07 plan §4.9), apart from the React component so the demo
// test (CoachDemo.test.ts) runs it without the board's CSS: per state, the CO-3 / CO-4 responses the coach screen gets
// (SSE bodies paced like the board: 700 ms thinking, 650 ms per sentence; JSON error envelopes for 402 / 409 / 429),
// then the G-01 answer of each further question. No network.
import type { CoachContext, CoachStreamEvent, FallbackReason } from "@repo/contracts/http/coach";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import {
  fixtureFrames,
  fixtureRef,
  framesToSse,
  g01Answer,
  type DemoState,
  type G01AnswerKey,
  type QuotaFixture,
} from "@/features/coach/fixtures";
import type { CoachTransport } from "@/features/coach/useCoachStream";

export interface CoachDemoProps {
  state: DemoState;
  reason: SubscriptionReason;
  fallback: FallbackReason;
  quota: QuotaFixture | null;
  scope: "game" | "general";
  history: number;
  stress: boolean;
}

/** One scripted answer to a CO-3 / CO-4 request. */
type Scripted =
  | { kind: "stream"; frames: CoachStreamEvent[] }
  | { kind: "json"; status: number; body: unknown; retryAfterSec?: number };

/** The board's pacing (V3CoachSuggested: 700 ms thinking, 650 ms per sentence). */
export const THINK_MS = 700;
export const SENTENCE_MS = 650;

const ENCODER = new TextEncoder();

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });
}

/** An SSE Response whose frames arrive at the board's pace; an abort errors the body as a real fetch would. */
function streamResponse(frames: readonly CoachStreamEvent[], signal: AbortSignal): Response {
  const chunks = framesToSse(frames).split(/(?<=\n\n)/);
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let sentences = 0;
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i]!;
        if (f.event === "sentence") await wait(sentences++ === 0 ? THINK_MS : SENTENCE_MS, signal);
        else if (f.event === "fallback" || f.event === "error") await wait(THINK_MS, signal);
        else if (f.event === "done" && f.data.stopped) await wait(SENTENCE_MS, signal);
        if (signal.aborted) {
          controller.error(new DOMException("The user aborted a request.", "AbortError"));
          return;
        }
        controller.enqueue(ENCODER.encode(chunks[i]!));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}

function jsonResponse(s: Extract<Scripted, { kind: "json" }>): Response {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (s.retryAfterSec !== undefined) headers["Retry-After"] = String(s.retryAfterSec);
  return new Response(JSON.stringify(s.body), { status: s.status, headers });
}

const KEYS: readonly G01AnswerKey[] = ["why_marked", "plan", "legend_style", "what_if"];

/** The G-01 answer a question gets: the chip's own answer, a what-if → Nd5, anything typed → the plan. */
function answerKeyFor(question: string, kind: string): G01AnswerKey {
  const exact = KEYS.find((k) => g01Answer(k).question === question);
  if (exact) return exact;
  return kind === "whatif" || /^what if\b/i.test(question) ? "what_if" : kind === "explain" ? "why_marked" : "plan";
}

/** A frame list moved to its own refs (each question gets the next user/coach pair). */
function withRefs(frames: CoachStreamEvent[], userRef: string, coachRef: string): CoachStreamEvent[] {
  return frames.map((f) => (f.event === "meta" ? { event: "meta", data: { ...f.data, userMessageRef: userRef, coachMessageRef: coachRef } } : f));
}

function envelope(code: string, message: string, extra: Record<string, unknown> = {}) {
  return { error: { code, message, requestId: "req_demo", ...extra } };
}

/** The scripted responses for a demo state, in the order its questions are asked. */
export function demoScript(p: CoachDemoProps): Scripted[] {
  const ask = (key: G01AnswerKey): Scripted => ({ kind: "stream", frames: fixtureFrames({ kind: "answer", key }) });
  switch (p.state) {
    case "streaming":
      return [ask("plan")];
    case "stopped": {
      const frames = fixtureFrames({ kind: "answer", key: "why_marked" });
      const head = frames.filter((f) => f.event === "meta" || f.event === "status" || (f.event === "sentence" && f.data.i < 2));
      return [{ kind: "stream", frames: [...head, { event: "done", data: { verified: false, counted: false, truncated: false, stopped: true } }] }];
    }
    case "error":
      return [{ kind: "stream", frames: fixtureFrames({ kind: "fallback", reason: p.fallback }) }];
    case "ratelimit":
      return [{ kind: "json", status: 429, retryAfterSec: 30, body: envelope("rate_limited", "Too many requests", { retryAfterSec: 30 }) }];
    case "paywall":
      return [{ kind: "json", status: 402, body: envelope("subscription_required", "Membership required", { details: { reason: p.reason } }) }];
    case "in_flight": {
      const busy: Scripted = { kind: "json", status: 409, retryAfterSec: 2, body: envelope("in_flight", "Still answering", { retryAfterSec: 2 }) };
      return [busy, busy, ask("why_marked")];
    }
    default:
      return [];
  }
}

/** The question a state sends on load (the palette's `?q=` path), or none. */
export function demoQuestion(state: DemoState): string | undefined {
  switch (state) {
    case "streaming":
      return g01Answer("plan").question;
    case "stopped":
    case "error":
    case "ratelimit":
    case "paywall":
    case "in_flight":
      return g01Answer("why_marked").question;
    default:
      return undefined;
  }
}

/** The in-memory transport: scripted responses first, then the G-01 answer of each question; CO-4 re-answers in place. */
export function demoTransport(script: Scripted[], context: () => CoachContext): CoachTransport {
  const queue = [...script];
  let n = 0;
  const asked = new Map<string, G01AnswerKey>();
  return {
    ask: async (body, signal) => {
      const next = queue.shift();
      if (next?.kind === "json") return jsonResponse(next);
      const key = answerKeyFor(body.question, body.kind);
      const userRef = fixtureRef(500 + 2 * n);
      const coachRef = fixtureRef(501 + 2 * n);
      n++;
      asked.set(coachRef, key);
      const frames = next?.kind === "stream" ? next.frames : fixtureFrames({ kind: "answer", key });
      return streamResponse(withRefs(frames, userRef, coachRef), signal);
    },
    retry: async (ref, signal) => {
      const key = asked.get(ref) ?? "why_marked";
      const userRef = fixtureRef(900);
      return streamResponse(withRefs(fixtureFrames({ kind: "regenerate", key }), userRef, ref), signal);
    },
    message: async () => {
      throw new Error("The demo keeps no messages");
    },
    threadPage: async () => ({ items: [], nextCursor: null }),
    context: async () => context(),
    feedback: async () => undefined,
    stop: () => undefined,
  };
}

