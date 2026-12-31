// useCoachStream's request runner and cache helpers (phase-07 plan §5.3; P7-F1 hand-back §5). `runCoachRequest` drives
// the REAL reducer here: the scripted G-01 streams (features/coach/fixtures.ts) go over the wire form (`framesToSse`
// → a Response body → `readSse` → `frameAction`), so every assertion is on the state the screen would render.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import type { CoachAskInput, CoachContext, CoachStreamEvent } from "@repo/contracts/http/coach";
import { CoachAsk as CoachAskSchema, CoachStreamEvent as CoachStreamEventSchema } from "@repo/contracts/http/coach";
import { qk } from "@/lib/api/keys";
import { SseIdleError } from "@/lib/sse";
import { coachReducer, initCoach, type CoachAction, type CoachState, type CoachTurn } from "./coachMachine";
import {
  FIXTURE_NOW,
  fixtureContext,
  fixtureFrames,
  fixtureQuota,
  framesToSse,
  g01Answer,
  g01PlyView,
  G01_GAME_REF,
  G01_THREAD_REF,
} from "./fixtures";
import {
  emptyThread,
  mergeThread,
  patchQuota,
  reasonOfEntitlement,
  RESEND_DELAY_MS,
  runCoachRequest,
  sleep,
  streamErrorCode,
  turnMessages,
  type RunDeps,
} from "./useCoachStream";

const ENC = new TextEncoder();

function sseResponse(frames: readonly CoachStreamEvent[] | string, opts: { splitEvery?: number; endWith?: "close" | "error" | "hang" } = {}): Response {
  const text = typeof frames === "string" ? frames : framesToSse(frames);
  const step = opts.splitEvery ?? 37; // split mid-line: the parser must stitch chunks
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < text.length; i += step) c.enqueue(ENC.encode(text.slice(i, i + step)));
      if (opts.endWith === "error") c.error(new TypeError("network error"));
      else if (opts.endWith !== "hang") c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function jsonError(status: number, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { code, message: code, ...extra } }), { status, headers: { "Content-Type": "application/json", ...headers } });
}

/** A screen's state after ASK, with the request the hook would send. */
function asked(question = g01Answer("plan").question): { state: CoachState; clientId: string } {
  const plyView = g01PlyView();
  let state = initCoach({
    scope: "game",
    gameRef: G01_GAME_REF,
    threadRef: null,
    plyView,
    analysisStatus: "done",
    quota: fixtureQuota("ok"),
    explain: false,
    online: true,
    now: FIXTURE_NOW,
  });
  const clientId = "4b0f0a7e-6a39-4f53-9f1e-3f8e2a1c5d10";
  state = coachReducer(state, { type: "ASK", clientId, now: FIXTURE_NOW, ask: { kind: "chip", chipKey: "plan", question } });
  return { state, clientId };
}

/** Runs one request against a list of responses (or thrown errors), reducing every action into the state. */
async function run(
  start: CoachState,
  responses: (Response | Error)[],
  extra: Partial<RunDeps> = {},
): Promise<{ state: CoachState; outcome: string; calls: number; actions: CoachAction[]; waits: number[]; httpErrors: unknown[] }> {
  let state = start;
  let calls = 0;
  const actions: CoachAction[] = [];
  const waits: number[] = [];
  const httpErrors: unknown[] = [];
  const next = async () => {
    const r = responses[calls++];
    if (!r) throw new Error("no more scripted responses");
    if (r instanceof Error) throw r;
    return r;
  };
  const ac = new AbortController();
  const outcome = await runCoachRequest(state.request!, {
    transport: { ask: next, retry: next },
    dispatch: (a) => {
      actions.push(a);
      state = coachReducer(state, a);
    },
    signal: ac.signal,
    now: () => FIXTURE_NOW + 1000,
    wait: async (ms) => {
      waits.push(ms);
    },
    onHttpError: (e) => httpErrors.push(e),
    ...extra,
  });
  return { state, outcome, calls, actions, waits, httpErrors };
}

function lastTurn(s: CoachState): CoachTurn {
  const e = s.entries[s.entries.length - 1];
  assert.ok(e && e.type === "turn");
  return e;
}

describe("runCoachRequest: answers", () => {
  it("a full G-01 answer over the wire: meta → sentences → annotation → quota → done, verified", async () => {
    const { state } = asked();
    const r = await run(state, [sseResponse(fixtureFrames({ kind: "answer", key: "plan" }))]);
    assert.equal(r.outcome, "done");
    assert.equal(r.calls, 1);
    assert.equal(r.state.phase, "answered");
    const turn = lastTurn(r.state);
    assert.equal(turn.status, "complete");
    assert.deepEqual(
      turn.sentences.map((s) => s.text),
      g01Answer("plan").sentences,
    );
    assert.equal(turn.done?.verified, true);
    assert.equal(turn.annotations.length, 1);
    assert.equal(r.state.threadRef, G01_THREAD_REF);
    assert.equal(r.state.active, null);
  });

  it("a regenerate: two sentences, retract from 1, re-checking, then the verified rest", async () => {
    const { state } = asked(g01Answer("why_marked").question);
    const seen: string[] = [];
    let s = state;
    const out = await runCoachRequest(s.request!, {
      transport: { ask: async () => sseResponse(fixtureFrames({ kind: "regenerate", key: "why_marked" })), retry: async () => new Response(null) },
      dispatch: (a) => {
        s = coachReducer(s, a);
        seen.push(s.phase);
      },
      signal: new AbortController().signal,
      now: () => FIXTURE_NOW,
      wait: async () => undefined,
    });
    assert.equal(out, "done");
    assert.ok(seen.includes("retracting"), "the screen went through re-checking");
    assert.deepEqual(
      lastTurn(s).sentences.map((x) => x.text),
      g01Answer("why_marked").sentences,
    );
  });

  it("a fallback answer ends in `fallback` with the server's text and engine line, not verified", async () => {
    const { state } = asked();
    const r = await run(state, [sseResponse(fixtureFrames({ kind: "fallback", reason: "unverified" }))]);
    assert.equal(r.state.phase, "fallback");
    const turn = lastTurn(r.state);
    assert.equal(turn.status, "fallback");
    assert.equal(turn.fallback?.reason, "unverified");
    assert.ok(turn.fallback?.engineLine);
    assert.equal(turn.done?.verified, false);
  });

  it("an `error` frame after two sentences: stream_error, the two sentences stay", async () => {
    const { state } = asked();
    const r = await run(state, [sseResponse(fixtureFrames({ kind: "error", code: "upstream_error" }))]);
    assert.equal(r.outcome, "error");
    assert.equal(r.state.phase, "stream_error");
    assert.equal(lastTurn(r.state).sentences.length, 2);
    assert.equal(lastTurn(r.state).error?.code, "upstream_error");
  });

  it("CRLF framing and one-byte chunks parse the same", async () => {
    const { state } = asked();
    const crlf = framesToSse(fixtureFrames({ kind: "answer", key: "plan" })).replace(/\n/g, "\r\n");
    const r = await run(state, [sseResponse(crlf, { splitEvery: 1 })]);
    assert.equal(r.state.phase, "answered");
  });

  it("the body ending without a terminal frame is a dropped connection (network), sentences kept", async () => {
    const { state } = asked();
    const frames = fixtureFrames({ kind: "answer", key: "plan" }).filter((f) => f.event !== "done" && f.event !== "quota");
    const r = await run(state, [sseResponse(frames)]);
    assert.equal(r.outcome, "error");
    assert.equal(lastTurn(r.state).error?.code, "network");
    assert.ok(lastTurn(r.state).sentences.length > 0);
  });

  it("a body error mid-stream is `network`; the idle watchdog is `idle`", async () => {
    const { state } = asked();
    const r1 = await run(state, [sseResponse(fixtureFrames({ kind: "answer", key: "plan" }).slice(0, 3), { endWith: "error" })]);
    assert.equal(lastTurn(r1.state).error?.code, "network");
    const r2 = await run(state, [sseResponse(fixtureFrames({ kind: "answer", key: "plan" }).slice(0, 2), { endWith: "hang" })], { idleMs: 30 });
    assert.equal(lastTurn(r2.state).error?.code, "idle");
    assert.ok(new SseIdleError(30) instanceof Error);
  });

  it("a frame the development validator rejects ends the stream as `protocol`", async () => {
    const { state } = asked();
    const validate = async (m: { event: string; data: string }) => {
      const r = CoachStreamEventSchema.safeParse({ event: m.event, data: JSON.parse(m.data) });
      return r.success ? null : "bad";
    };
    const bad = `${framesToSse(fixtureFrames({ kind: "answer", key: "plan" }).slice(0, 2))}event: sentence\ndata: {"i":0,"text":"x","verified":false,"checks":[]}\n\n`;
    const original = console.error;
    console.error = () => undefined;
    try {
      const r = await run(state, [sseResponse(bad)], { validate });
      assert.equal(r.outcome, "error");
      assert.equal(lastTurn(r.state).error?.code, "protocol");
    } finally {
      console.error = original;
    }
  });

  it("an unverified sentence is never painted even without the validator (reducer guard)", async () => {
    const { state } = asked();
    const bad = `${framesToSse(fixtureFrames({ kind: "answer", key: "plan" }).slice(0, 2))}event: sentence\ndata: {"i":0,"text":"Qd2 wins.","verified":false,"checks":[]}\n\n`;
    const r = await run(state, [sseResponse(bad)]);
    assert.equal(lastTurn(r.state).sentences.length, 0);
    assert.equal(r.state.phase, "stream_error");
  });
});

describe("runCoachRequest: pre-stream errors and the one resend", () => {
  it("a 5xx is resent once after 1 s with the same request, then streams", async () => {
    const { state } = asked();
    const r = await run(state, [jsonError(503, "unavailable"), sseResponse(fixtureFrames({ kind: "answer", key: "plan" }))]);
    assert.equal(r.calls, 2);
    assert.deepEqual(r.waits, [RESEND_DELAY_MS]);
    assert.equal(r.state.phase, "answered");
    assert.equal(r.httpErrors.length, 0);
  });

  it("two 5xx in a row: HTTP_ERROR, the question stays with Try again", async () => {
    const { state } = asked();
    const r = await run(state, [jsonError(500, "internal"), jsonError(500, "internal")]);
    assert.equal(r.outcome, "http");
    assert.equal(r.calls, 2);
    assert.equal(r.state.phase, "stream_error");
    assert.equal(lastTurn(r.state).error?.code, "http");
    assert.equal(r.httpErrors.length, 1, "the global reaction ran once");
  });

  it("a network failure is resent once, then `network`", async () => {
    const { state } = asked();
    const r = await run(state, [new TypeError("Failed to fetch"), new TypeError("Failed to fetch")]);
    assert.equal(r.calls, 2);
    assert.equal(lastTurn(r.state).error?.code, "network");
  });

  it("429 rate_limited: the burst pause with the server's seconds; the bubble goes, the draft comes back", async () => {
    const { state } = asked();
    const r = await run(state, [jsonError(429, "rate_limited", { retryAfterSec: 30 }, { "Retry-After": "30" })]);
    assert.equal(r.calls, 1, "a 4xx is never resent");
    assert.equal(r.state.phase, "ratelimit");
    assert.equal(r.state.limit?.kind, "burst");
    assert.equal(r.state.entries.length, 0);
  });

  it("429 fair_use_limit: the fair-use pause with its scope and reset instant", async () => {
    const { state } = asked();
    const resetsAt = "2026-11-18T18:30:00.000Z";
    const r = await run(state, [jsonError(429, "fair_use_limit", { retryAfterSec: 3600, details: { scope: "day", resetsAt } })]);
    assert.equal(r.state.phase, "ratelimit");
    assert.deepEqual(r.state.limit && { kind: r.state.limit.kind, scope: "scope" in r.state.limit ? r.state.limit.scope : null }, { kind: "fair_use", scope: "day" });
  });

  it("402 with a reason: the paywall sheet for that reason", async () => {
    const { state } = asked();
    const r = await run(state, [jsonError(402, "subscription_required", { details: { reason: "payment_failed" } })]);
    assert.equal(r.state.phase, "paywall");
    assert.equal(r.state.paywall?.reason, "payment_failed");
    assert.equal(r.state.paywall?.trigger, "http_402");
  });

  it("409 in_flight: the in-flight note and a resend of the same clientId (TICK)", async () => {
    const { state, clientId } = asked();
    const r = await run(state, [jsonError(409, "in_flight", { retryAfterSec: 2 })]);
    assert.equal(r.state.phase, "in_flight");
    const ticked = coachReducer(r.state, { type: "TICK", now: FIXTURE_NOW + 10_000 });
    assert.equal(ticked.phase, "sending");
    assert.equal(ticked.request?.clientId, clientId);
    assert.ok((ticked.request?.seq ?? 0) > (state.request?.seq ?? 0));
  });

  it("409 conflict analysis_not_done: not_ready", async () => {
    const { state } = asked();
    const r = await run(state, [jsonError(409, "conflict", { details: { reason: "analysis_not_done" } })]);
    assert.equal(r.state.phase, "not_ready");
  });

  it("an abort before the response is quiet (Stop already moved the screen on)", async () => {
    const { state } = asked();
    const ac = new AbortController();
    ac.abort();
    let dispatched = 0;
    const out = await runCoachRequest(state.request!, {
      transport: {
        ask: async () => {
          throw new DOMException("aborted", "AbortError");
        },
        retry: async () => new Response(null),
      },
      dispatch: () => dispatched++,
      signal: ac.signal,
      now: () => FIXTURE_NOW,
      wait: sleep,
    });
    assert.equal(out, "aborted");
    assert.equal(dispatched, 0);
  });

  it("CO-4: a retry request goes to transport.retry with the coach message ref", async () => {
    const { state } = asked();
    const first = await run(state, [sseResponse(fixtureFrames({ kind: "fallback", reason: "upstream" }))]);
    const turn = lastTurn(first.state);
    const retried = coachReducer(first.state, { type: "RETRY", clientId: "9d7c2a11-1c1e-4a51-8f43-0b5f6c7d8e9f", now: FIXTURE_NOW, target: { turnId: turn.id } });
    assert.equal(retried.request?.type, "retry");
    let gotRef: string | null = null;
    let s = retried;
    await runCoachRequest(retried.request!, {
      transport: {
        ask: async () => {
          throw new Error("CO-3 must not be called");
        },
        retry: async (ref) => {
          gotRef = ref;
          return sseResponse(fixtureFrames({ kind: "regenerate", key: "why_marked" }));
        },
      },
      dispatch: (a) => (s = coachReducer(s, a)),
      signal: new AbortController().signal,
      now: () => FIXTURE_NOW,
      wait: async () => undefined,
    });
    assert.equal(gotRef, turn.coachMessageRef);
    assert.equal(s.phase, "answered");
  });

  it("M4: Stop after `meta` but before any text, then Try again → CO-4 retry of that coach message, never CO-3", async () => {
    const { state } = asked();
    const ac = new AbortController();
    let s = state;
    // The stream sends `meta`; the member presses Stop right after it (the hook's stop(): STOP, then abort).
    await runCoachRequest(state.request!, {
      transport: { ask: async () => sseResponse(fixtureFrames({ kind: "answer", key: "plan" })), retry: async () => new Response(null) },
      dispatch: (a) => {
        s = coachReducer(s, a);
        if (a.type === "META") {
          s = coachReducer(s, { type: "STOP", now: FIXTURE_NOW + 300 });
          ac.abort();
        }
      },
      signal: ac.signal,
      now: () => FIXTURE_NOW,
      wait: async () => undefined,
    });
    const stopped = lastTurn(s);
    assert.equal(s.phase, "stopped");
    assert.equal(stopped.sentences.length, 0);
    assert.ok(stopped.coachMessageRef);
    s = coachReducer(s, { type: "RETRY", clientId: "9d7c2a11-1c1e-4a51-8f43-0b5f6c7d8e9f", now: FIXTURE_NOW + 1_000, target: { turnId: stopped.id } });
    const calls: string[] = [];
    await runCoachRequest(s.request!, {
      transport: {
        ask: async () => {
          calls.push("ask");
          throw new Error("CO-3 must not be called");
        },
        retry: async (ref) => {
          calls.push(`retry:${ref}`);
          return sseResponse(fixtureFrames({ kind: "answer", key: "plan" }));
        },
      },
      dispatch: (a) => (s = coachReducer(s, a)),
      signal: new AbortController().signal,
      now: () => FIXTURE_NOW + 2_000,
      wait: async () => undefined,
    });
    assert.deepEqual(calls, [`retry:${stopped.coachMessageRef}`]);
    assert.equal(s.phase, "answered");
    assert.ok(lastTurn(s).sentences.length > 0);
  });

  it("M4: Stop before `meta`, then Try again → CO-3 with the stopped question's own clientId (round 9 item J)", async () => {
    const { state, clientId } = asked();
    let s = coachReducer(state, { type: "STOP", now: FIXTURE_NOW + 100 });
    assert.equal(lastTurn(s).coachMessageRef, null);
    s = coachReducer(s, { type: "RETRY", clientId: "9d7c2a11-1c1e-4a51-8f43-0b5f6c7d8e9f", now: FIXTURE_NOW + 1_000, target: { turnId: lastTurn(s).id } });
    const bodies: CoachAskInput[] = [];
    await runCoachRequest(s.request!, {
      transport: {
        ask: async (body) => {
          bodies.push(body);
          return sseResponse(fixtureFrames({ kind: "answer", key: "plan" }));
        },
        retry: async () => {
          throw new Error("no coach message to retry");
        },
      },
      dispatch: (a) => (s = coachReducer(s, a)),
      signal: new AbortController().signal,
      now: () => FIXTURE_NOW + 2_000,
      wait: async () => undefined,
    });
    assert.equal(bodies.length, 1);
    // (Round 9 item J: the stopped question's own clientId; a fresh one counted a stale Try again twice in run 8.)
    assert.equal(bodies[0]!.clientId, clientId);
    assert.equal(s.phase, "answered");
  });
});

describe("cache helpers", () => {
  it("turnMessages: the user and coach messages from a finished turn, refs from the server", async () => {
    const { state } = asked();
    const r = await run(state, [sseResponse(fixtureFrames({ kind: "answer", key: "plan" }))]);
    const turn = lastTurn(r.state);
    const [user, coach] = turnMessages(turn, 36, FIXTURE_NOW);
    assert.equal(user?.role, "user");
    assert.equal(user?.ref, turn.userMessageRef);
    assert.equal(user?.text, g01Answer("plan").question);
    assert.equal(coach?.role, "coach");
    assert.equal(coach?.ref, turn.coachMessageRef);
    assert.equal(coach?.status, "complete");
    assert.equal(coach?.verified, true);
    assert.ok(coach?.sentences.every((s) => s.v));
    assert.ok(coach?.annotations?.arrows.length);
    // The frames are valid contract messages.
    for (const m of [user, coach]) assert.ok(m && typeof m.createdAt === "string" && !Number.isNaN(Date.parse(m.createdAt)));
  });

  it("mergeThread appends new messages to the newest page and replaces one already there (CO-4)", () => {
    const ctx = fixtureContext({ history: 3 });
    const data = { pages: [{ items: ctx.messages.slice(0, 2), nextCursor: "c1" }, { items: ctx.messages.slice(2), nextCursor: null }], pageParams: ["c1", null] };
    const replaced = { ...ctx.messages[1]!, sentences: [{ t: "A new verified answer.", v: true }] };
    const added = { ...ctx.messages[0]!, ref: "cm7coachfixturemsg00009999" };
    const merged = mergeThread(data, [replaced, added]);
    assert.equal(merged.pages[0]!.items[1]!.sentences[0]!.t, "A new verified answer.");
    assert.equal(merged.pages[1]!.items.at(-1)!.ref, "cm7coachfixturemsg00009999");
    assert.equal(merged.pages.flatMap((p) => p.items).length, ctx.messages.length + 1);
    assert.deepEqual(mergeThread(undefined, []), emptyThread());
  });

  it("patchQuota writes the stream's quota into every coach context (one shared fair-use position)", () => {
    const qc = new QueryClient();
    const game = fixtureContext({ scope: "game" });
    const general = fixtureContext({ scope: "general" });
    qc.setQueryData<CoachContext>(qk.coach.context({ scope: "game", gameRef: G01_GAME_REF }), game);
    qc.setQueryData<CoachContext>(qk.coach.context({ scope: "general" }), general);
    const low = fixtureQuota("low");
    patchQuota(qc, low);
    assert.deepEqual(qc.getQueryData<CoachContext>(qk.coach.context({ scope: "game", gameRef: G01_GAME_REF }))?.quota, low);
    assert.deepEqual(qc.getQueryData<CoachContext>(qk.coach.context({ scope: "general" }))?.quota, low);
  });

  it("reasonOfEntitlement: payment failure, trial used, trial available, else expired", () => {
    const base = { status: null, paymentIssue: null, trial: { active: false, used: false, endsAt: null, daysLeft: null, eligible: false } } as const;
    assert.equal(reasonOfEntitlement({ ...base, paymentIssue: { state: "expired", accessEndsAt: "2026-11-01T00:00:00.000Z", accessEndsAtLabel: "Nov 1" } }), "payment_failed");
    assert.equal(reasonOfEntitlement({ ...base, trial: { ...base.trial, used: true } }), "trial_used");
    assert.equal(reasonOfEntitlement({ ...base, trial: { ...base.trial, eligible: true } }), "trial_available");
    assert.equal(reasonOfEntitlement(base), "expired");
  });

  it("streamErrorCode maps the machine's `conflict` to the analytics `http`", () => {
    assert.equal(streamErrorCode("conflict"), "http");
    assert.equal(streamErrorCode("idle"), "idle");
  });

  it("sleep resolves at once on abort", async () => {
    const ac = new AbortController();
    const t = Date.now();
    const p = sleep(10_000, ac.signal);
    ac.abort();
    await p;
    assert.ok(Date.now() - t < 1_000);
  });
});

describe("the request body", () => {
  it("the ASK body the hook sends parses as CO-3's CoachAsk", () => {
    const { state } = asked();
    assert.equal(state.request?.type, "ask");
    const body = (state.request as { body: CoachAskInput }).body;
    assert.equal(CoachAskSchema.safeParse(body).success, true);
  });
});
