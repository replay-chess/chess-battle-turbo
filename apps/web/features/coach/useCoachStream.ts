"use client";

// The coach screen's effects (phase-07 plan §5.3; P7-F1 hand-back §5). The reducer (coachMachine.ts) decides what the
// screen shows; this hook performs what it asks for and turns what happens into actions:
//
// - every new `state.request.seq` is sent exactly once: CO-3 `POST /api/coach/messages` or CO-4
//   `POST /api/coach/messages/{ref}/retry`, read with `readSse` (25 s idle watchdog), each frame → `frameAction`;
// - a pre-stream non-2xx → `readApiError` → `reactToApiError(kind "stream", inline paywall / rate limit / errors)` →
//   `HTTP_ERROR`; a 5xx or a network failure is retried once after 1 s with the same body (the server dedupes by
//   clientId) before it becomes an error;
// - `meta` seeds the new thread's cache entry, `quota` patches every coach context, and a finished answer is written
//   into `qk.coach.thread(threadRef)` (the user message and the coach message, from the server's refs);
// - Stop: the coach message ref is read BEFORE `STOP`, then the fetch is aborted and the stop beacon (CO-9) sent; the
//   same beacon on `pagehide` mid-stream and when the membership ends while an answer streams (D19);
// - `TICK` runs once a second only while a limit is on screen; a dropped stream is recovered through CO-5 once online.
//
// All I/O goes through a `CoachTransport` (CoachRuntimeContext): the real one talks to the coach routes, the
// `/dev/ui/coach` demo passes a scripted in-memory one, so the demo makes no request at all. Contract types are
// imported as types only; development builds validate every frame with the zod union through a dynamic import that
// production builds drop (AP-12). `runCoachRequest` is pure apart from its deps, for useCoachStream.test.ts.
import { createContext, useContext, useEffect, useReducer, useRef, useState } from "react";
import { useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import type {
  CoachAskInput,
  CoachContext,
  CoachFeedback,
  CoachMessageView,
  CoachQuota,
  CoachStreamFrame,
  CoachThreadPage,
} from "@repo/contracts/http/coach";
import type { Entitlement } from "@repo/contracts/http/me";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import { api, BUILD_ID } from "@/lib/api/client";
import { readApiError, reactToApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { coachRateLimitedProps, trackCoach } from "@/lib/analytics/coach-events";
import { isSseIdleError, readSse, SSE_IDLE_MS, type SseMessage } from "@/lib/sse";
import {
  activeTurn,
  coachReducer,
  frameAction,
  initCoach,
  isBusy,
  needsRecovery,
  turnAnnotation,
  type CoachAction,
  type CoachAsk,
  type CoachHttpFailure,
  type CoachInit,
  type CoachRequest,
  type CoachState,
  type CoachStreamFailure,
  type CoachTurn,
} from "./coachMachine";

// ── Transport ───────────────────────────────────────────────────────────────────────────────────────────────────
export interface CoachTransport {
  /** CO-3: the SSE response (or a JSON error envelope). */
  ask(body: CoachAskInput, signal: AbortSignal): Promise<Response>;
  /** CO-4: the SSE response of a regenerated answer. */
  retry(ref: string, signal: AbortSignal): Promise<Response>;
  /** CO-5: one message (recovery after a dropped stream). */
  message(ref: string, signal: AbortSignal): Promise<CoachMessageView>;
  /** CO-2: an older page of a thread. */
  threadPage(threadRef: string, before: string | null, signal: AbortSignal): Promise<CoachThreadPage>;
  /** CO-1: the ply-free context (focus refetch). */
  context(input: { scope: "game"; gameRef: string } | { scope: "general" }, signal: AbortSignal): Promise<CoachContext>;
  /** CO-7: rating + reason. */
  feedback(ref: string, body: CoachFeedback): Promise<void>;
  /**
   * CO-9: the stop beacon. Never throws. Round 10 (item 10, run 9 #13: Try again 0.03 s after a Stop raced the Stop and
   * the new attempt was stopped by it): the member's own Stop (`wait`) is a request whose end the hook waits for before
   * any next request, so the server records the Stop before a Try again claims the answer; a page going away beacons.
   */
  stop(ref: string, opts?: { wait?: boolean }): void | Promise<void>;
}

/** Round 10 (item 10): how long a request after a Stop waits for the Stop to be recorded (then it goes anyway). */
export const STOP_SETTLE_MS = 2_000;

const enc = encodeURIComponent;

function streamInit(body: string, signal: AbortSignal): RequestInit {
  return {
    method: "POST",
    headers: { Accept: "text/event-stream", "Content-Type": "application/json", "x-rc-build": BUILD_ID },
    body,
    signal,
    credentials: "same-origin",
    cache: "no-store",
  };
}

/**
 * FIX-C round 6 (run 4: five coach requests waited 10.6-17.6 s for their headers while the server took < 0.5 s): the
 * ask is sent again, ONCE, with the same body (the same clientId) when no headers came within ASK_HEDGE_MS. The
 * server answers a repeated clientId by replaying (or waiting for and replaying) the same answer, never with a second
 * model call. The request that loses is drained, not cancelled: a cancel would stop the answer the other one replays.
 */
export const ASK_HEDGE_MS = 4_000;

export function hedgedFetch(start: () => Promise<Response>, hedgeMs: number = ASK_HEDGE_MS): Promise<Response> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let pending = 0;
    let firstError: unknown = null;
    const launch = () => {
      pending += 1;
      start().then(
        (res) => {
          pending -= 1;
          if (settled) {
            void res.body?.pipeTo(new WritableStream()).catch(() => undefined);
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve(res);
        },
        (err) => {
          pending -= 1;
          firstError ??= err;
          if (!settled && pending === 0 && (hedged || err instanceof DOMException)) {
            settled = true;
            clearTimeout(timer);
            reject(firstError);
          }
        },
      );
    };
    let hedged = false;
    const timer = setTimeout(() => {
      if (settled) return;
      hedged = true;
      launch();
    }, hedgeMs);
    launch();
  });
}

/** The coach routes (P7-D1 CO-1/2/5/7/9, P7-D2 CO-3/4). */
export const httpCoachTransport: CoachTransport = {
  ask: (body, signal) => hedgedFetch(() => fetch("/api/coach/messages", streamInit(JSON.stringify(body), signal))),
  retry: (ref, signal) => fetch(`/api/coach/messages/${enc(ref)}/retry`, streamInit("{}", signal)),
  message: async (ref, signal) => (await api(`/api/coach/messages/${enc(ref)}`, { signal })).data as CoachMessageView,
  threadPage: async (threadRef, before, signal) =>
    (await api(`/api/coach/threads/${enc(threadRef)}/messages`, { query: { before: before ?? undefined, limit: 20 }, signal })).data as CoachThreadPage,
  context: async (input, signal) =>
    (await api("/api/coach/context", { query: input.scope === "game" ? { scope: "game", gameRef: input.gameRef } : { scope: "general" }, signal }))
      .data as CoachContext,
  feedback: async (ref, body) => {
    await api(`/api/coach/messages/${enc(ref)}/feedback`, { method: "POST", body });
  },
  stop: (ref, opts) => {
    const url = `/api/coach/messages/${enc(ref)}/stop`;
    if (opts?.wait) {
      // (A keepalive fetch survives the page going on; its promise ends when the server has recorded the Stop.)
      try {
        return fetch(url, { method: "POST", keepalive: true }).then(
          () => undefined,
          () => undefined,
        );
      } catch {
        return;
      }
    }
    try {
      // (Client only: `navigator` exists; a browser without sendBeacon gets the keepalive fetch.)
      if (navigator.sendBeacon?.(url)) return;
      // (credentials: "same-origin" is fetch's default.)
      void fetch(url, { method: "POST", keepalive: true }).catch(() => undefined);
    } catch {
      // A beacon that cannot be queued: the server's 90 s sweep ends the row (§7.4).
    }
  },
};

/** What a screen needs that a demo replaces (no network, fixed flags and viewer, forced connectivity). */
export interface CoachRuntime {
  transport: CoachTransport;
  /** /dev/ui/coach: no realtime, no focus refetch, no PostHog, flags and viewer from here. */
  demo: boolean;
  /** Forces `navigator.onLine` (the demo's `state=offline`). */
  online?: boolean;
  /** The demo's flag values (live screens read `useFlag`). */
  flags?: Partial<Record<"coach-voice" | "coach-feedback", boolean>>;
  /** The demo's viewer (live screens read `qk.me()`). */
  viewer?: { name: string; timeZone: string | null };
  /** The demo's initial draft (live screens restore sessionStorage). */
  initialDraft?: string;
  /** The demo's clock (FIXTURE_NOW-relative fixtures); live screens use Date.now. */
  now?: () => number;
}

export const CoachRuntimeContext = createContext<CoachRuntime>({ transport: httpCoachTransport, demo: false });

export function useCoachRuntime(): CoachRuntime {
  return useContext(CoachRuntimeContext);
}

// ── One request ─────────────────────────────────────────────────────────────────────────────────────────────────
/** The pause before the one retry of a 5xx / network failure (§5.3). */
export const RESEND_DELAY_MS = 1_000;

/** `meta: { paywall, rateLimitUi, errorUi }` for every coach stream (P7-F1 errors.p07.test.ts pins the reactions). */
export const STREAM_ERROR_META = { paywall: "inline", rateLimitUi: "inline", errorUi: "inline" } as const;

export interface RunDeps {
  transport: Pick<CoachTransport, "ask" | "retry">;
  dispatch: (a: CoachAction) => void;
  signal: AbortSignal;
  now: () => number;
  /** Resolves after `ms` (or at once when the signal aborts). */
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The global reaction (reactToApiError) for a pre-stream error. */
  onHttpError?: (err: CoachHttpFailure) => void;
  /** Side effects of a frame after its action is dispatched (cache writes). */
  onFrame?: (m: SseMessage) => void;
  /** Development: a problem with a frame (zod), or null. */
  validate?: (m: SseMessage) => Promise<string | null>;
  online?: () => boolean;
  idleMs?: number;
}

export type RunOutcome = "done" | "error" | "http" | "aborted";

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

async function drain(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // nothing to release
  }
}

/** Sends one request of the machine and dispatches what happens, until a terminal frame, an error or an abort. */
export async function runCoachRequest(req: CoachRequest, deps: RunDeps): Promise<RunOutcome> {
  const { clientId } = req;
  let res: Response | null = null;
  for (let attempt = 0; res === null; attempt++) {
    let r: Response;
    try {
      r = req.type === "ask" ? await deps.transport.ask(req.body, deps.signal) : await deps.transport.retry(req.ref, deps.signal);
    } catch {
      if (deps.signal.aborted) return "aborted";
      if (attempt === 0) {
        await deps.wait(RESEND_DELAY_MS, deps.signal);
        if (deps.signal.aborted) return "aborted";
        continue;
      }
      const code = deps.online && !deps.online() ? "offline" : "network";
      deps.dispatch({ type: "HTTP_ERROR", clientId, now: deps.now(), error: { status: 0, code } });
      return "http";
    }
    if (r.ok) {
      res = r;
      break;
    }
    if (r.status >= 500 && attempt === 0) {
      await drain(r);
      await deps.wait(RESEND_DELAY_MS, deps.signal);
      if (deps.signal.aborted) return "aborted";
      continue;
    }
    const err = await readApiError(r);
    if (deps.signal.aborted) return "aborted";
    deps.onHttpError?.(err);
    deps.dispatch({ type: "HTTP_ERROR", clientId, now: deps.now(), error: err });
    return "http";
  }

  try {
    for await (const m of readSse(res, { idleMs: deps.idleMs ?? SSE_IDLE_MS })) {
      if (deps.signal.aborted) return "aborted";
      if (deps.validate) {
        const problem = await deps.validate(m);
        if (problem) {
          console.error(`[coach] SSE frame "${m.event}" does not match its contract: ${problem}`);
          deps.dispatch({ type: "STREAM_ERROR", clientId, now: deps.now(), code: "protocol", retryable: true });
          return "error";
        }
      }
      const action = frameAction(clientId, m, deps.now());
      deps.dispatch(action);
      deps.onFrame?.(m);
      if (action.type === "STREAM_ERROR") return "error";
      if (action.type === "DONE") return "done";
    }
  } catch (err) {
    if (deps.signal.aborted) return "aborted";
    deps.dispatch({ type: "STREAM_ERROR", clientId, now: deps.now(), code: isSseIdleError(err) ? "idle" : "network", retryable: true });
    return "error";
  }
  if (deps.signal.aborted) return "aborted";
  // The body ended without `done` or `error`: the connection dropped.
  deps.dispatch({ type: "STREAM_ERROR", clientId, now: deps.now(), code: "network", retryable: true });
  return "error";
}

/** Development only: the frame against the contract's zod union (the import is dropped from production builds). */
async function devValidateFrame(m: SseMessage): Promise<string | null> {
  if (process.env.NODE_ENV !== "production") {
    const { CoachStreamEvent } = await import("@repo/contracts/http/coach");
    let data: unknown;
    try {
      data = JSON.parse(m.data);
    } catch {
      return "not JSON";
    }
    const r = CoachStreamEvent.safeParse({ event: m.event, data });
    return r.success ? null : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  }
  return null;
}

// ── Cache writes ────────────────────────────────────────────────────────────────────────────────────────────────
export type ThreadData = InfiniteData<CoachThreadPage, string | null>;

/** An empty thread cache entry (a thread created by this screen's first question). */
export function emptyThread(): ThreadData {
  return { pages: [{ items: [], nextCursor: null }], pageParams: [null] };
}

/** The two messages a finished turn leaves in its thread, from the server's refs and the verified sentences. */
export function turnMessages(turn: CoachTurn, ply: number | null, now: number): CoachMessageView[] {
  if (!turn.coachMessageRef || !turn.done) return [];
  const at = new Date(turn.startedAt).toISOString();
  const status: CoachMessageView["status"] = turn.status === "stopped" ? "aborted" : turn.status === "fallback" ? "fallback" : "complete";
  const coach: CoachMessageView = {
    ref: turn.coachMessageRef,
    role: "coach",
    kind: turn.kind,
    status,
    ply,
    text: null,
    sentences: turn.sentences.map((s) => ({ t: s.text, v: true })),
    verified: turn.done.verified,
    fallback: turn.fallback,
    annotations: turnAnnotation(turn),
    rating: null,
    createdAt: new Date(turn.endedAt ?? now).toISOString(),
  };
  if (!turn.showQuestion || !turn.userMessageRef) return [coach];
  const user: CoachMessageView = {
    ref: turn.userMessageRef,
    role: "user",
    kind: turn.kind,
    status: "complete",
    ply,
    text: turn.question,
    sentences: [],
    verified: false,
    fallback: null,
    annotations: null,
    rating: null,
    createdAt: at,
  };
  return [user, coach];
}

/**
 * Writes finished messages into a thread's pages: a message already there (a CO-4 regenerate of a cached answer, a
 * refetch) is replaced in place, the others are appended to the newest page.
 */
export function mergeThread(data: ThreadData | undefined, messages: readonly CoachMessageView[]): ThreadData {
  const base = data && data.pages.length > 0 ? data : emptyThread();
  const byRef = new Map(messages.map((m) => [m.ref, m]));
  const pages = base.pages.map((p) => ({
    ...p,
    items: p.items.map((m) => {
      const next = byRef.get(m.ref);
      if (!next) return m;
      byRef.delete(m.ref);
      return next;
    }),
  }));
  const rest = messages.filter((m) => byRef.has(m.ref));
  if (rest.length > 0) {
    const last = pages[pages.length - 1]!;
    pages[pages.length - 1] = { ...last, items: [...last.items, ...rest] };
  }
  return { pages, pageParams: base.pageParams };
}

/** Every coach context gets the stream's quota (one shared fair-use position across games). */
export function patchQuota(qc: QueryClient, quota: CoachQuota): void {
  qc.setQueriesData<CoachContext>({ queryKey: qk.coach.contexts() }, (d) => (d ? { ...d, quota } : d));
}

/** The 402 reason an `entitlement:changed{member:false}` stands for (the RenewSheet's copy). */
export function reasonOfEntitlement(e: Pick<Entitlement, "trial" | "paymentIssue" | "status">): SubscriptionReason {
  if (e.paymentIssue?.state === "expired" || e.status === "failed" || e.status === "on_hold") return "payment_failed";
  if (e.trial.used) return "trial_used";
  if (e.trial.eligible) return "trial_available";
  return "expired";
}

/** `coach_stream_error.code` for a machine failure (`conflict` was a pre-stream HTTP answer). */
export function streamErrorCode(code: CoachStreamFailure): "idle" | "network" | "protocol" | "http" | "upstream_error" | "upstream_timeout" | "internal" {
  return code === "conflict" ? "http" : code;
}

// ── The hook ────────────────────────────────────────────────────────────────────────────────────────────────────
export interface UseCoachStreamOptions {
  init: CoachInit;
  /** The context this screen reads (quota patches, the new thread's ref). */
  contextKey: { scope: "game"; gameRef: string } | { scope: "general" };
  /** The thread title for a new thread (the context's `thread.title`). */
  threadTitle: string;
  /** `plyView.ply` for the messages written into the thread cache. */
  ply: number | null;
}

export interface CoachStream {
  state: CoachState;
  dispatch: (a: CoachAction) => void;
  ask: (ask: CoachAsk) => void;
  retryTurn: (turnId: string) => void;
  retryMessage: (m: Pick<CoachMessageView, "ref" | "kind" | "status">, question: string) => void;
  /** Sends the question the server held back for the AI permission (`state.held`). */
  sendHeld: () => void;
  stop: () => void;
  now: () => number;
  /**
   * The last second-tick's time while a limit is on screen (0 before the first). TICK keeps the reducer's state
   * unchanged until the limit ends, so this is what re-renders the screen once a second: the burst countdown is live.
   */
  clock?: number;
}

function newClientId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  // RFC 4122 v4 from getRandomValues (older Safari has no randomUUID).
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function useCoachStream(opts: UseCoachStreamOptions): CoachStream {
  const runtime = useCoachRuntime();
  const qc = useQueryClient();
  const now = runtime.now ?? Date.now;
  const [state, dispatch] = useReducer(coachReducer, opts.init, initCoach);
  const stateRef = useRef(state);
  const sent = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const written = useRef(new Set<string>());
  const recovering = useRef(new Set<string>());
  /** Round 10 (item 10): the member's Stop, until the server has recorded it (the next request waits for it). */
  const pendingStop = useRef<Promise<void> | null>(null);
  const optsRef = useRef(opts);
  useEffect(() => {
    stateRef.current = state;
    optsRef.current = opts;
  });

  // ── send each new request once ──
  const request = state.request;
  useEffect(() => {
    if (!request || request.seq <= sent.current) return;
    sent.current = request.seq;
    controller.current?.abort();
    const ac = new AbortController();
    controller.current = ac;
    const { transport } = runtime;
    const gate = pendingStop.current;
    pendingStop.current = null;
    const settled = gate ? Promise.race([gate, sleep(STOP_SETTLE_MS, ac.signal).catch(() => undefined)]) : Promise.resolve();
    void settled.then(() => {
      if (ac.signal.aborted) return;
      return runCoachRequest(request, {
      transport,
      dispatch,
      signal: ac.signal,
      now,
      wait: sleep,
      online: () => (runtime.online ?? (typeof navigator === "undefined" || navigator.onLine)),
      onHttpError: (err) => {
        if (runtime.demo) return;
        reactToApiError(err, { kind: "stream", meta: STREAM_ERROR_META, queryClient: qc });
      },
      validate: process.env.NODE_ENV !== "production" ? devValidateFrame : undefined,
      onFrame: (m) => {
        if (m.event === "meta") {
          const frame = safeJson<CoachStreamFrame<"meta">>(m.data);
          if (!frame) return;
          const key = qk.coach.thread(frame.threadRef);
          if (!qc.getQueryData(key)) qc.setQueryData<ThreadData>(key, emptyThread());
          qc.setQueryData<CoachContext>(qk.coach.context(optsRef.current.contextKey), (d) =>
            d && !d.thread ? { ...d, thread: { ref: frame.threadRef, title: optsRef.current.threadTitle } } : d,
          );
        } else if (m.event === "quota") {
          const quota = safeJson<CoachQuota>(m.data);
          if (quota) patchQuota(qc, quota);
        }
      },
    });
    }).finally(() => {
      if (controller.current === ac) controller.current = null;
    });
    // `request` changes identity only with a new seq (or when cleared); the run is keyed on seq above.
  }, [request, runtime, qc, now]);

  // Abort on unmount (a route change); the pagehide beacon below covers a closed tab.
  useEffect(() => () => controller.current?.abort(), []);

  // ── finished answers into the thread cache ──
  useEffect(() => {
    const threadRef = state.threadRef;
    if (!threadRef) return;
    const out: CoachMessageView[] = [];
    for (const e of state.entries) {
      if (e.type !== "turn" || !e.done || !e.coachMessageRef) continue;
      const key = `${e.id}:${e.coachMessageRef}:${e.endedAt ?? 0}`;
      if (written.current.has(key)) continue;
      written.current.add(key);
      out.push(...turnMessages(e, optsRef.current.ply, now()));
    }
    if (out.length > 0) qc.setQueryData<ThreadData>(qk.coach.thread(threadRef), (d) => mergeThread(d, out));
  }, [state.entries, state.threadRef, qc, now]);

  // ── TICK while a limit is on screen ──
  const limited = state.limit !== null;
  const [clock, setClock] = useState(0);
  useEffect(() => {
    if (!limited) return;
    const t = setInterval(() => {
      const at = now();
      setClock(at);
      dispatch({ type: "TICK", now: at });
    }, 1_000);
    return () => clearInterval(t);
  }, [limited, now]);

  // ── recovery after a dropped stream (CO-5) ──
  const recoverRef = needsRecovery(state);
  useEffect(() => {
    if (!recoverRef || recovering.current.has(recoverRef)) return;
    recovering.current.add(recoverRef);
    const ac = new AbortController();
    runtime.transport
      .message(recoverRef, ac.signal)
      .then((message) => dispatch({ type: "RECOVER", message }))
      .catch(() => undefined);
    return () => ac.abort();
  }, [recoverRef, runtime.transport]);

  // ── Stop beacon on pagehide mid-stream ──
  useEffect(() => {
    const onHide = () => {
      const turn = activeTurn(stateRef.current);
      if (turn?.coachMessageRef && isBusy(stateRef.current.phase)) runtime.transport.stop(turn.coachMessageRef);
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [runtime.transport]);

  useCoachTelemetry(state, now);

  const ask = (a: CoachAsk) => {
    const s = stateRef.current;
    dispatch({ type: "ASK", clientId: newClientId(), now: now(), ask: a });
    trackCoach("coach_question_sent", {
      kind: a.kind,
      ...(a.chipKey ? { chipKey: a.chipKey } : {}),
      length: Math.min(500, a.question.trim().length),
      scope: s.scope,
      retry: false,
    });
  };

  const retryTurn = (turnId: string) => {
    const turn = stateRef.current.entries.find((e): e is CoachTurn => e.type === "turn" && e.id === turnId);
    if (!turn) return;
    dispatch({ type: "RETRY", clientId: newClientId(), now: now(), target: { turnId } });
    trackCoach("coach_retry_clicked", { fromStatus: turn.status === "fallback" ? "fallback" : turn.status === "stopped" ? "aborted" : "failed" });
    trackCoach("coach_question_sent", { kind: turn.kind, length: Math.min(500, turn.question.length), scope: stateRef.current.scope, retry: true });
  };

  const retryMessage = (m: Pick<CoachMessageView, "ref" | "kind" | "status">, question: string) => {
    dispatch({ type: "RETRY", clientId: newClientId(), now: now(), target: { ref: m.ref, kind: m.kind, question } });
    trackCoach("coach_retry_clicked", { fromStatus: m.status === "fallback" ? "fallback" : m.status === "aborted" ? "aborted" : "failed" });
    trackCoach("coach_question_sent", { kind: m.kind, length: Math.min(500, question.length), scope: stateRef.current.scope, retry: true });
  };

  const stop = () => {
    const s = stateRef.current;
    if (!isBusy(s.phase)) return;
    // The ref first: STOP clears the active turn.
    const turn = activeTurn(s);
    // Round 8 (run 6: Stop at 0.4 s, before `meta`, then 409 for two minutes): with no ref yet the question's clientId
    // names the stream (the server waits a few seconds for that question to be stored).
    const ref = turn?.coachMessageRef ?? turn?.clientId;
    dispatch({ type: "STOP", now: now() });
    controller.current?.abort();
    if (ref) {
      const p = runtime.transport.stop(ref, { wait: true });
      if (p) pendingStop.current = p;
    }
    if (turn) trackCoach("coach_stopped", { afterMs: clampMs(now() - turn.startedAt), sentencesShown: Math.min(40, turn.sentences.length) });
  };

  // After "Allow": the question the server held back goes out. It was counted when the member sent it.
  const sendHeld = () => {
    const held = stateRef.current.held;
    if (!held) return;
    dispatch({ type: "CLEAR_HELD" });
    if (held.type === "ask") dispatch({ type: "ASK", clientId: newClientId(), now: now(), ask: held.ask });
    else dispatch({ type: "RETRY", clientId: newClientId(), now: now(), target: { ref: held.ref, kind: held.kind, question: held.question } });
  };

  return { state, dispatch, ask, retryTurn, retryMessage, sendHeld, stop, now, clock };
}

/**
 * `entitlement:changed` while the screen is open: an answer in progress is stopped where it is (fetch aborted, stop
 * beacon), then the paywall (§4.2.3). The hook's `stop` cannot be used: ENTITLEMENT must win over STOP's `stopped`.
 */
export function entitlementEnded(stream: CoachStream, transport: CoachTransport, entitlement: Entitlement): void {
  const s = stream.state;
  const turn = activeTurn(s);
  if (turn?.coachMessageRef && isBusy(s.phase)) transport.stop(turn.coachMessageRef);
  stream.dispatch({ type: "ENTITLEMENT", now: stream.now(), entitled: false, reason: reasonOfEntitlement(entitlement) });
}

function safeJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function clampMs(ms: number): number {
  return Math.max(0, Math.min(86_400_000, Math.round(ms)));
}

// ── Telemetry from state changes (§10.1 client events; trackCoach never sends on /dev/**) ─────────────────────────
function useCoachTelemetry(state: CoachState, now: () => number): void {
  const seen = useRef(new Map<string, string>());
  const prevPhase = useRef(state.phase);
  useEffect(() => {
    for (const e of state.entries) {
      if (e.type !== "turn") continue;
      const before = seen.current.get(e.id) ?? "";
      const firstKey = `${e.clientId}:first`;
      if (e.firstSentenceAt !== null && !seen.current.has(firstKey)) {
        seen.current.set(firstKey, "1");
        trackCoach("coach_first_sentence", { ms: clampMs(e.firstSentenceAt - e.startedAt), kind: e.kind, replay: e.replay });
      }
      const mark = `${e.clientId}:${e.status}`;
      if (before === mark) continue;
      seen.current.set(e.id, mark);
      if (e.status === "complete" || e.status === "fallback") {
        trackCoach("coach_answer_shown", {
          verified: e.done?.verified ?? false,
          sentences: Math.min(40, e.sentences.length),
          truncated: e.done?.truncated ?? false,
          ...(e.fallback ? { fallbackReason: e.fallback.reason } : {}),
          ms: clampMs((e.endedAt ?? e.startedAt) - e.startedAt),
        });
        if (e.fallback) trackCoach("coach_fallback_shown", { reason: e.fallback.reason });
      } else if (e.status === "failed" && e.error) {
        trackCoach("coach_stream_error", { code: streamErrorCode(e.error.code), sentencesShown: Math.min(40, e.sentences.length) });
      }
    }
    const was = prevPhase.current;
    prevPhase.current = state.phase;
    if (was === state.phase) return;
    if (state.phase === "ratelimit" && state.limit) {
      const l = state.limit;
      if (l.kind === "burst") trackCoach("coach_rate_limited", coachRateLimitedProps("rate_limited", null, l.retryAfterSec));
      else if (l.kind === "fair_use") trackCoach("coach_rate_limited", coachRateLimitedProps("fair_use_limit", l.scope, Math.ceil((l.until - now()) / 1000)));
    } else if (state.phase === "in_flight") {
      trackCoach("coach_in_flight", {});
    } else if (state.phase === "paywall" && state.paywall) {
      trackCoach("coach_paywall_shown", { reason: state.paywall.reason, trigger: state.paywall.trigger });
    }
  }, [state, now]);
}
