// The coach screen's state machine (phase-07 plan §4.2.3, §4.2.4, §5.3). One pure reducer, no React, no I/O, no zod:
// `useCoachStream` (P7-F2) owns the effects (fetch, readSse, AbortController, the stop beacon, cache writes) and turns
// what happens into actions; this module decides what the screen shows. Contract types are imported as types only
// (AP-12), so the coach chunks carry no zod.
//
// Phases are the §4.2.3 table; `data-phase` on `[data-testid="coach-root"]` is `state.phase`. The plan's actions are
// ASK, META, STATUS, SENTENCE, ANNOTATION, RETRACT, FALLBACK, QUOTA, DONE, STREAM_ERROR, HTTP_ERROR, STOP, TICK, ONLINE,
// ENTITLEMENT, ANALYSIS_DONE and RESET. The interactions of §4.2.4 that change what the screen shows add INPUT (the
// draft), RETRY (Try again → CO-4), DISMISS_SHEET / ENGINE_LINE (the RenewSheet's secondary rows), RECOVER (CO-5 after a
// dropped stream), ANALYSIS_PROGRESS (`analysis:progress`), SHOW_ON_BOARD / CLEAR_WHATIF (the board overlay) and
// CLEAR_NOTICE.
//
// Effects are requested through state, never performed: every send (a new question, a resend of the same `clientId`
// after 409 `in_flight`, a Try again) sets `state.request` with a new `seq`; the hook sends each `seq` once. Stream
// actions carry the request's `clientId`, and frames of any other request (an aborted one, a stopped one) are ignored.
import type {
  Annotation,
  CoachAskInput,
  CoachFallbackView,
  CoachKind,
  CoachMessageView,
  CoachQuota,
  CoachScope,
  CoachStreamFrame,
  EngineLine,
  PlyView,
} from "@repo/contracts/http/coach";
import type { FairUseScope, SubscriptionReason } from "@repo/contracts/http/codes";
import { COACH_QUESTION_MAX_CHARS } from "@repo/contracts/limits";
import type { SseMessage } from "@/lib/sse";

// ── Phases ──────────────────────────────────────────────────────────────────────────────────────────────────────
export const COACH_PHASES = [
  "loading",
  "not_ready",
  "suggested",
  "explain",
  "typing",
  "sending",
  "thinking",
  "engine",
  "streaming",
  "retracting",
  "answered",
  "stopped",
  "fallback",
  "stream_error",
  "ratelimit",
  "in_flight",
  "paywall",
  "offline",
] as const;
export type CoachPhase = (typeof COACH_PHASES)[number];

/** The board's `data-props` state (§4.2.3 "Board state" column). */
export type CoachBoardState = "suggested" | "explain" | "typing" | "streaming" | "error" | "ratelimit" | "paywall";

const BUSY: ReadonlySet<CoachPhase> = new Set(["sending", "thinking", "engine", "streaming", "retracting"]);
/** Phases a question can be asked from (idle, with or without history). */
const ASKABLE: ReadonlySet<CoachPhase> = new Set(["suggested", "explain", "typing", "answered", "stopped", "fallback", "stream_error"]);

export function isBusy(phase: CoachPhase): boolean {
  return BUSY.has(phase);
}

// ── State ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** Client-side reasons a stream ended without `done` (plus the server's in-stream `error.code`s). */
export type CoachStreamFailure =
  | "idle"
  | "network"
  | "protocol"
  | "http"
  | "conflict"
  | "upstream_error"
  | "upstream_timeout"
  | "internal";

export type CoachTurnSentence = CoachStreamFrame<"sentence">;
export type CoachTurnAnnotation = CoachStreamFrame<"annotation">;

/** One question asked on this screen and its answer, while it is not (or not yet) in the thread cache. */
export interface CoachTurn {
  type: "turn";
  /** Stable local id (the first clientId): React key, RETRY target. */
  id: string;
  /** The clientId of the request now answering this turn (stream frames carry it). */
  clientId: string;
  kind: CoachKind;
  question: string;
  chipKey: string | null;
  whatIfUci: string | null;
  /** False for a Try again on a message already in the thread cache: its question bubble is the cached one. */
  showQuestion: boolean;
  /** The coach message this turn re-answers (CO-4). */
  retryOf: string | null;
  userMessageRef: string | null;
  coachMessageRef: string | null;
  /** `meta.model`: a model call, a stored explanation or a template (engine line without a model). */
  source: "llm" | "stored" | "template" | null;
  replay: boolean;
  status: "pending" | "streaming" | "complete" | "fallback" | "stopped" | "failed";
  /** The `status` frame label ("Checking Nd5 with the engine"); null = the phase default. */
  statusLabel: string | null;
  sentences: CoachTurnSentence[];
  annotations: CoachTurnAnnotation[];
  fallback: CoachFallbackView | null;
  done: CoachStreamFrame<"done"> | null;
  error: { code: CoachStreamFailure; retryable: boolean } | null;
  /** Sends of this clientId (the first + `in_flight` resends, for at most IN_FLIGHT_WAIT_MS). */
  attempts: number;
  /** The draft before the question was sent; restored when the server refuses the question (429, 402, 401). */
  draftBefore: string;
  startedAt: number;
  firstSentenceAt: number | null;
  endedAt: number | null;
  /** Round 9 item J: the member pressed Stop on this turn (what was shown stays; the server's copy never replaces it). */
  memberStopped?: boolean;
}

/** "Show the engine's best line" from the RenewSheet: a local message, no request (§4.2.3 paywall). */
export interface CoachEngineNote {
  type: "engine_note";
  id: string;
  engineLine: EngineLine;
  createdAt: number;
}

export type CoachEntry = CoachTurn | CoachEngineNote;

/**
 * How long a question answered `in_flight` (another tab's answer streams) keeps re-sending before it gives up: the
 * server's whole-answer deadline (45 s) and the staleness sweep of a dead stream (90 s), with room for both.
 */
export const IN_FLIGHT_WAIT_MS = 100_000;

export type CoachLimit =
  | { kind: "burst"; retryAfterSec: number; until: number }
  | { kind: "fair_use"; scope: FairUseScope; resetsAt: string; until: number }
  | { kind: "in_flight"; until: number; resend: boolean };

export interface CoachPaywall {
  reason: SubscriptionReason;
  trigger: "http_402" | "entitlement_event" | "on_load";
  /** "Not now" closes the sheet; the input stays disabled. */
  sheetOpen: boolean;
}

/** What the hook must send. Each new `seq` is sent exactly once. */
export type CoachRequest =
  | { seq: number; type: "ask"; clientId: string; body: CoachAskInput }
  | { seq: number; type: "retry"; clientId: string; ref: string };

export type CoachNotice = "illegal_move" | "gone" | null;

/**
 * What the server held back until the member allows the AI coach (403 `ai_permission_required`; the website only with
 * COACH_AI_PERMISSION=everyone). The screen asks (./AiPermissionDialog.tsx) and, after "Allow", sends it again.
 */
export type CoachHeld = { type: "ask"; ask: CoachAsk } | { type: "retry"; ref: string; kind: CoachKind; question: string };

export interface CoachState {
  phase: CoachPhase;
  scope: CoachScope;
  gameRef: string | null;
  threadRef: string | null;
  /** `plyView.ply` (game scope; the general board's position too). */
  ply: number | null;
  sideToMove: "w" | "b" | null;
  engineLine: EngineLine | null;
  /** The input's text. */
  draft: string;
  /** The explain card is on screen (`explain=1` with a labelled move; hidden after a send). */
  explainOpen: boolean;
  explainQuestion: string | null;
  entries: CoachEntry[];
  /** The clientId of the request in flight, or null. */
  active: string | null;
  quota: CoachQuota | null;
  limit: CoachLimit | null;
  paywall: CoachPaywall | null;
  online: boolean;
  /** The phase to return to when the connection is back. */
  offlineFrom: CoachPhase | null;
  analysis: { status: "done" | "running" | "failed" | "none"; pct: number | null };
  notice: CoachNotice;
  held: CoachHeld | null;
  /** The what-if move on the board (WhatIfMarker) until the next question or "Back to position". */
  whatIf: { uci: string; question: string } | null;
  /** "Show on board": the answer whose annotation is drawn (a turn id or a cached message ref). */
  shown: { key: string; annotation: Annotation } | null;
  request: CoachRequest | null;
  seq: number;
}

export interface CoachInit {
  scope: CoachScope;
  gameRef: string | null;
  threadRef: string | null;
  plyView: PlyView | null;
  analysisStatus: "done" | "running" | "failed" | "none";
  analysisPct?: number | null;
  quota: CoachQuota | null;
  /** `explain=1` in the URL. */
  explain: boolean;
  online: boolean;
  /** B26 read-only (owner decision D1 = yes): a lapsed member who loads the page sees the sheet at once. */
  paywallOnLoad?: SubscriptionReason | null;
  /** A restored draft (sessionStorage, §4.2.4). */
  draft?: string;
  /** `now` for a quota already reached on load. */
  now?: number;
}

// ── Actions ─────────────────────────────────────────────────────────────────────────────────────────────────────
export type CoachAsk = { kind: CoachKind; question: string; chipKey?: string; whatIfUci?: string };

/** A failed pre-stream response (an ApiError satisfies it). */
export type CoachHttpFailure = {
  status: number;
  code: string;
  reason?: string;
  retryAfterSec?: number;
  details?: Record<string, unknown>;
};

export type CoachAction =
  | { type: "ASK"; clientId: string; now: number; ask: CoachAsk }
  | { type: "RETRY"; clientId: string; now: number; target: { turnId: string } | { ref: string; kind: CoachKind; question: string } }
  | { type: "INPUT"; text: string }
  | { type: "META"; clientId: string; frame: CoachStreamFrame<"meta"> }
  | { type: "STATUS"; clientId: string; frame: CoachStreamFrame<"status"> }
  | { type: "SENTENCE"; clientId: string; now: number; frame: CoachStreamFrame<"sentence"> }
  | { type: "ANNOTATION"; clientId: string; now: number; frame: CoachStreamFrame<"annotation"> }
  | { type: "RETRACT"; clientId: string; now: number; frame: CoachStreamFrame<"retract"> }
  | { type: "FALLBACK"; clientId: string; frame: CoachStreamFrame<"fallback"> }
  /** From the stream (`clientId`) or a context refetch (no `clientId`). */
  | { type: "QUOTA"; clientId?: string; now: number; quota: CoachQuota }
  | { type: "DONE"; clientId: string; now: number; frame: CoachStreamFrame<"done"> }
  | { type: "STREAM_ERROR"; clientId: string; now: number; code: CoachStreamFailure; retryable: boolean }
  | { type: "HTTP_ERROR"; clientId: string; now: number; error: CoachHttpFailure }
  | { type: "STOP"; now: number }
  | { type: "TICK"; now: number }
  | { type: "ONLINE"; online: boolean }
  | { type: "ENTITLEMENT"; now: number; entitled: boolean; reason?: SubscriptionReason }
  | { type: "ANALYSIS_PROGRESS"; pct: number }
  | { type: "ANALYSIS_DONE" }
  | { type: "RECOVER"; message: CoachMessageView }
  | { type: "DISMISS_SHEET" }
  | { type: "REOPEN_SHEET" }
  | { type: "ENGINE_LINE"; now: number }
  | { type: "SHOW_ON_BOARD"; key: string; annotation: Annotation | null }
  | { type: "CLEAR_WHATIF" }
  | { type: "CLEAR_NOTICE" }
  /** The AI permission was answered or closed: nothing is held any more. */
  | { type: "CLEAR_HELD" }
  | { type: "RESET"; init: CoachInit };

// ── Pure helpers ────────────────────────────────────────────────────────────────────────────────────────────────
// C0 and C1 controls, DEL, and the bidi overrides/isolates (a question is shown back to the member as text).
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;
const LINE_BREAKS = /[\t\n\r\u2028\u2029]+/g;

/**
 * The question's length as it would be sent (what the counter shows): line breaks folded, control characters
 * stripped, trimmed, not cut. Round 7 D4 (staging: a pasted 520-character question was cut to 500 without a word):
 * over 500 the box shows the counter in red and Send is disabled; nothing is cut.
 */
export function questionLength(text: string): number {
  return foldQuestion(text).length;
}

/** How many characters the question is over the 500 limit, as it would be sent (0: within it). */
export function questionOver(text: string): number {
  return Math.max(0, questionLength(text) - COACH_QUESTION_MAX_CHARS);
}

function foldQuestion(text: string): string {
  return text.replace(LINE_BREAKS, " ").replace(CONTROL, "").replace(/ {2,}/g, " ").trim();
}

/** §4.2.4: trimmed, control characters stripped (the server validates again), at most 500 characters. */
export function sanitizeQuestion(text: string): string {
  return foldQuestion(text).slice(0, COACH_QUESTION_MAX_CHARS).trim();
}

const SUBSCRIPTION_REASONS: readonly SubscriptionReason[] = ["trial_available", "trial_used", "expired", "payment_failed"];
const FAIR_USE: readonly FairUseScope[] = ["day", "month", "trial", "cost"];

function subscriptionReason(reason: string | undefined): SubscriptionReason {
  return SUBSCRIPTION_REASONS.includes(reason as SubscriptionReason) ? (reason as SubscriptionReason) : "expired";
}

function fairUseLimit(scope: unknown, resetsAt: unknown, retryAfterSec: number | undefined, now: number): CoachLimit {
  const at = typeof resetsAt === "string" ? Date.parse(resetsAt) : NaN;
  const until = Number.isFinite(at) ? at : now + Math.max(1, retryAfterSec ?? 60) * 1000;
  return {
    kind: "fair_use",
    scope: FAIR_USE.includes(scope as FairUseScope) ? (scope as FairUseScope) : "day",
    resetsAt: Number.isFinite(at) ? (resetsAt as string) : new Date(until).toISOString(),
    until,
  };
}

/** The phase an idle screen rests in, from the draft and the explain card. */
function resting(s: Pick<CoachState, "draft" | "explainOpen" | "explainQuestion">): CoachPhase {
  if (s.explainOpen && s.explainQuestion !== null && s.draft === s.explainQuestion) return "explain";
  return s.draft.trim().length > 0 ? "typing" : "suggested";
}

function afterIdle(s: CoachState, phase: CoachPhase): CoachState {
  if (!s.online && ASKABLE.has(phase)) return { ...s, phase: "offline", offlineFrom: phase };
  return { ...s, phase };
}

function activeTurnIndex(s: CoachState, clientId: string): number {
  if (s.active === null || s.active !== clientId) return -1;
  for (let i = s.entries.length - 1; i >= 0; i--) {
    const e = s.entries[i]!;
    if (e.type === "turn" && e.clientId === clientId) return i;
  }
  return -1;
}

function withTurn(s: CoachState, index: number, patch: Partial<CoachTurn>): CoachEntry[] {
  const entries = s.entries.slice();
  entries[index] = { ...(entries[index] as CoachTurn), ...patch };
  return entries;
}

function withoutEntry(s: CoachState, index: number): CoachEntry[] {
  return s.entries.filter((_, i) => i !== index);
}

function askBody(s: CoachState, clientId: string, ask: CoachAsk, question: string): CoachAskInput {
  const body: CoachAskInput = { clientId, scope: s.scope, kind: ask.kind, question };
  if (s.threadRef) body.threadRef = s.threadRef;
  // Game threads always name the game and the ply; the general thread does so only for a what-if move, which is
  // played on the latest game's position (§4.3).
  if (s.gameRef && s.ply !== null && (s.scope === "game" || ask.kind === "whatif")) {
    body.gameRef = s.gameRef;
    body.ply = s.ply;
  }
  if (ask.chipKey) body.chipKey = ask.chipKey;
  if (ask.whatIfUci) body.whatIfUci = ask.whatIfUci;
  return body;
}

function newTurn(p: {
  clientId: string;
  now: number;
  kind: CoachKind;
  question: string;
  chipKey: string | null;
  whatIfUci: string | null;
  showQuestion: boolean;
  retryOf: string | null;
  draftBefore: string;
}): CoachTurn {
  return {
    type: "turn",
    id: p.clientId,
    clientId: p.clientId,
    kind: p.kind,
    question: p.question,
    chipKey: p.chipKey,
    whatIfUci: p.whatIfUci,
    showQuestion: p.showQuestion,
    retryOf: p.retryOf,
    userMessageRef: null,
    coachMessageRef: null,
    source: null,
    replay: false,
    status: "pending",
    statusLabel: null,
    sentences: [],
    annotations: [],
    fallback: null,
    done: null,
    error: null,
    attempts: 1,
    draftBefore: p.draftBefore,
    startedAt: p.now,
    firstSentenceAt: null,
    endedAt: null,
  };
}

/** A question the server refused before answering: the bubble goes, the draft comes back. */
function dropTurn(s: CoachState, index: number): CoachState {
  const turn = s.entries[index] as CoachTurn;
  return { ...s, entries: withoutEntry(s, index), active: null, request: null, draft: turn.draftBefore };
}

function protocolError(s: CoachState, index: number, now: number): CoachState {
  const turn = s.entries[index] as CoachTurn;
  const entries = withTurn(s, index, {
    status: turn.fallback ? "fallback" : "failed",
    error: { code: "protocol", retryable: true },
    endedAt: now,
  });
  return afterIdle({ ...s, entries, active: null, request: null }, turn.fallback ? "fallback" : "stream_error");
}

// ── Init ────────────────────────────────────────────────────────────────────────────────────────────────────────
export function initCoach(init: CoachInit): CoachState {
  const explain = init.scope === "game" && init.explain && init.plyView?.explain ? init.plyView.explain : null;
  const draft = init.draft !== undefined && init.draft !== "" ? init.draft.slice(0, COACH_QUESTION_MAX_CHARS) : (explain?.question ?? "");
  const base: CoachState = {
    phase: "suggested",
    scope: init.scope,
    gameRef: init.gameRef,
    threadRef: init.threadRef,
    ply: init.plyView?.ply ?? null,
    sideToMove: init.plyView?.position.sideToMove ?? null,
    engineLine: init.plyView?.engineLine ?? null,
    draft,
    explainOpen: explain !== null,
    explainQuestion: explain?.question ?? null,
    entries: [],
    active: null,
    quota: init.quota,
    limit: null,
    paywall: null,
    online: init.online,
    offlineFrom: null,
    analysis: { status: init.analysisStatus, pct: init.analysisPct ?? null },
    notice: null,
    held: null,
    whatIf: null,
    shown: null,
    request: null,
    seq: 0,
  };
  if (init.paywallOnLoad) {
    return { ...base, phase: "paywall", paywall: { reason: init.paywallOnLoad, trigger: "on_load", sheetOpen: true } };
  }
  if (init.scope === "game" && init.analysisStatus !== "done") return { ...base, phase: "not_ready" };
  if (init.quota?.state === "reached" && init.quota.scope) {
    const limit = fairUseLimit(init.quota.scope, init.quota.resetsAt, undefined, init.now ?? Date.now());
    return { ...base, phase: "ratelimit", limit };
  }
  return afterIdle(base, resting(base));
}

// ── Reducer ─────────────────────────────────────────────────────────────────────────────────────────────────────
export function coachReducer(s: CoachState, a: CoachAction): CoachState {
  switch (a.type) {
    case "ASK": {
      if (!canAsk(s)) return s;
      // (A typed question over the limit never gets here: the composer disables Send and Enter over 500, D4.)
      const question = sanitizeQuestion(a.ask.question);
      if (!question) return s;
      if (a.ask.kind === "whatif" && !a.ask.whatIfUci) return s;
      if (a.ask.kind === "explain" && !s.explainQuestion) return s;
      const seq = s.seq + 1;
      const turn = newTurn({
        clientId: a.clientId,
        now: a.now,
        kind: a.ask.kind,
        question,
        chipKey: a.ask.chipKey ?? null,
        whatIfUci: a.ask.whatIfUci ?? null,
        showQuestion: true,
        retryOf: null,
        draftBefore: s.draft,
      });
      return {
        ...s,
        phase: "sending",
        draft: "",
        explainOpen: false,
        entries: [...s.entries, turn],
        active: a.clientId,
        notice: null,
        whatIf: a.ask.kind === "whatif" && a.ask.whatIfUci ? { uci: a.ask.whatIfUci, question } : null,
        shown: null,
        request: { seq, type: "ask", clientId: a.clientId, body: askBody(s, a.clientId, a.ask, question) },
        seq,
      };
    }

    case "RETRY": {
      if (!canAsk(s)) return s;
      const seq = s.seq + 1;
      if ("turnId" in a.target) {
        const { turnId } = a.target;
        const index = s.entries.findIndex((e) => e.type === "turn" && e.id === turnId);
        if (index < 0) return s;
        const turn = s.entries[index] as CoachTurn;
        if (turn.status === "complete" || turn.status === "pending" || turn.status === "streaming") return s;
        // With a coach message on the server, CO-4 re-answers it. Without one (the question never got a `meta`) the
        // question is sent again with the SAME clientId (round 9 item J, run 8 #20: a stale Try again re-asked with a
        // fresh clientId and was counted twice): the server re-answers an answer stopped before any text in place, and
        // replays (not counted) one that was already answered.
        const ref = turn.coachMessageRef;
        const clientId = ref ? a.clientId : turn.clientId;
        const entries = withTurn(s, index, {
          clientId,
          status: "pending",
          statusLabel: null,
          sentences: [],
          annotations: [],
          fallback: null,
          done: null,
          error: null,
          attempts: 1,
          startedAt: a.now,
          firstSentenceAt: null,
          endedAt: null,
          memberStopped: false,
          ...(ref ? { retryOf: ref } : {}),
        });
        const request: CoachRequest = ref
          ? { seq, type: "retry", clientId, ref }
          : {
              seq,
              type: "ask",
              clientId,
              body: askBody(s, clientId, { kind: turn.kind, question: turn.question, chipKey: turn.chipKey ?? undefined, whatIfUci: turn.whatIfUci ?? undefined }, turn.question),
            };
        return { ...s, phase: "sending", entries, active: clientId, notice: null, request, seq };
      }
      const { ref, kind, question } = a.target;
      const turn = newTurn({
        clientId: a.clientId,
        now: a.now,
        kind,
        question,
        chipKey: null,
        whatIfUci: null,
        showQuestion: false,
        retryOf: ref,
        draftBefore: s.draft,
      });
      return {
        ...s,
        phase: "sending",
        entries: [...s.entries, turn],
        active: a.clientId,
        notice: null,
        request: { seq, type: "retry", clientId: a.clientId, ref },
        seq,
      };
    }

    case "INPUT": {
      // D4: the draft is kept whole (the composer shows how far over 500 it is and blocks Send); only an absurd paste is
      // bounded, far above the limit, so the counter still shows it over the limit.
      const draft = a.text.slice(0, 1e4);
      if (draft === s.draft) return s;
      const next = { ...s, draft, notice: null };
      const idle = s.phase === "suggested" || s.phase === "typing" || s.phase === "explain" || s.phase === "answered" ||
        s.phase === "stopped" || s.phase === "fallback" || s.phase === "stream_error";
      return idle ? { ...next, phase: resting(next) } : next;
    }

    case "META": {
      const index = activeTurnIndex(s, a.clientId);
      if (index < 0) return s;
      const entries = withTurn(s, index, {
        userMessageRef: a.frame.userMessageRef,
        coachMessageRef: a.frame.coachMessageRef,
        source: a.frame.model,
        replay: a.frame.replay,
        status: "streaming",
      });
      return { ...s, entries, threadRef: a.frame.threadRef, phase: s.phase === "sending" ? "thinking" : s.phase };
    }

    case "STATUS": {
      const index = activeTurnIndex(s, a.clientId);
      if (index < 0) return s;
      const turn = s.entries[index] as CoachTurn;
      const label = a.frame.label ?? null;
      const phase: CoachPhase =
        a.frame.phase === "engine"
          ? "engine"
          : a.frame.phase === "rechecking"
            ? "retracting"
            : a.frame.phase === "writing" && turn.sentences.length > 0
              ? "streaming"
              : "thinking";
      return { ...s, phase, entries: withTurn(s, index, { statusLabel: label }) };
    }

    case "SENTENCE": {
      const index = activeTurnIndex(s, a.clientId);
      if (index < 0) return s;
      const turn = s.entries[index] as CoachTurn;
      // Only verified sentences are painted (R-VER-01); `i` must continue the bubble (§7.3 order guarantees).
      if (a.frame.verified !== true || a.frame.i !== turn.sentences.length) return protocolError(s, index, a.now);
      const entries = withTurn(s, index, {
        sentences: [...turn.sentences, a.frame],
        firstSentenceAt: turn.firstSentenceAt ?? a.now,
        statusLabel: null,
      });
      return { ...s, phase: "streaming", entries };
    }

    case "ANNOTATION": {
      const index = activeTurnIndex(s, a.clientId);
      if (index < 0) return s;
      const turn = s.entries[index] as CoachTurn;
      if (a.frame.i >= turn.sentences.length) return protocolError(s, index, a.now);
      const annotations = [...turn.annotations.filter((x) => x.i !== a.frame.i), a.frame].sort((x, y) => x.i - y.i);
      return { ...s, entries: withTurn(s, index, { annotations }) };
    }

    case "RETRACT": {
      const index = activeTurnIndex(s, a.clientId);
      if (index < 0) return s;
      const turn = s.entries[index] as CoachTurn;
      if (a.frame.fromIndex > turn.sentences.length) return protocolError(s, index, a.now);
      const entries = withTurn(s, index, {
        sentences: turn.sentences.slice(0, a.frame.fromIndex),
        annotations: turn.annotations.filter((x) => x.i < a.frame.fromIndex),
        statusLabel: null,
      });
      const shown = s.shown?.key === turn.id ? null : s.shown;
      return { ...s, phase: "retracting", entries, shown };
    }

    case "FALLBACK": {
      const index = activeTurnIndex(s, a.clientId);
      if (index < 0) return s;
      return { ...s, entries: withTurn(s, index, { fallback: a.frame }) };
    }

    case "QUOTA": {
      if (a.clientId !== undefined && activeTurnIndex(s, a.clientId) < 0) return s;
      const next = { ...s, quota: a.quota };
      // A focus refetch (or the stream) shows the cap has reset: the fair-use pause ends early.
      if (s.limit?.kind === "fair_use" && a.quota.state !== "reached" && a.quota.state !== "ended") {
        return afterIdle({ ...next, limit: null }, resting(next));
      }
      return next;
    }

    case "DONE": {
      const index = activeTurnIndex(s, a.clientId);
      if (index < 0) return s;
      const turn = s.entries[index] as CoachTurn;
      const status: CoachTurn["status"] = a.frame.stopped ? "stopped" : turn.fallback ? "fallback" : "complete";
      const entries = withTurn(s, index, { status, done: a.frame, endedAt: a.now, statusLabel: null });
      const next: CoachState = { ...s, entries, active: null, request: null };
      if (status === "complete" && s.quota?.state === "reached" && s.quota.scope) {
        // The answer that used the last question: shown in full, then the fair-use pause.
        return { ...next, phase: "ratelimit", limit: fairUseLimit(s.quota.scope, s.quota.resetsAt, undefined, a.now) };
      }
      return afterIdle(next, status === "stopped" ? "stopped" : status === "fallback" ? "fallback" : "answered");
    }

    case "STREAM_ERROR": {
      const index = activeTurnIndex(s, a.clientId);
      if (index < 0) return s;
      const turn = s.entries[index] as CoachTurn;
      // A fallback already received is the answer (the stream died before its `done`).
      const status: CoachTurn["status"] = turn.fallback ? "fallback" : "failed";
      const entries = withTurn(s, index, {
        status,
        error: { code: a.code, retryable: a.retryable },
        endedAt: a.now,
        statusLabel: null,
      });
      return afterIdle({ ...s, entries, active: null, request: null }, status === "fallback" ? "fallback" : "stream_error");
    }

    case "HTTP_ERROR": {
      const index = activeTurnIndex(s, a.clientId);
      if (index < 0) return s;
      return httpError(s, index, a.error, a.now);
    }

    case "STOP": {
      if (!isBusy(s.phase) || s.active === null) return s;
      const index = activeTurnIndex(s, s.active);
      if (index < 0) return s;
      const entries = withTurn(s, index, { status: "stopped", endedAt: a.now, statusLabel: null, memberStopped: true });
      return afterIdle({ ...s, entries, active: null, request: null }, "stopped");
    }

    case "TICK": {
      const limit = s.limit;
      if (!limit || a.now < limit.until) return s;
      if (limit.kind === "in_flight") {
        const index = s.active === null ? -1 : activeTurnIndex(s, s.active);
        if (index < 0) return { ...s, limit: null, phase: resting(s) };
        const turn = s.entries[index] as CoachTurn;
        if (!limit.resend) {
          // Waited IN_FLIGHT_WAIT_MS already: the other tab's answer reaches the thread through the cache; this bubble goes.
          const dropped = dropTurn({ ...s, limit: null }, index);
          return afterIdle(dropped, resting(dropped));
        }
        if (s.request === null) {
          const dropped = dropTurn({ ...s, limit: null }, index);
          return afterIdle(dropped, resting(dropped));
        }
        const seq = s.seq + 1;
        const entries = withTurn(s, index, { attempts: turn.attempts + 1 });
        return { ...s, limit: null, phase: "sending", entries, request: { ...s.request, seq }, seq };
      }
      return afterIdle({ ...s, limit: null }, resting(s));
    }

    case "ONLINE": {
      if (a.online === s.online) return s;
      if (!a.online) {
        const next = { ...s, online: false };
        return ASKABLE.has(s.phase) ? { ...next, phase: "offline", offlineFrom: s.phase } : next;
      }
      const next = { ...s, online: true, offlineFrom: null };
      if (s.phase !== "offline") return next;
      // An answer state (answered, stopped, fallback, stream_error) comes back as it was; an idle input follows the
      // draft, which may have changed while offline.
      const from = s.offlineFrom;
      const keep = from === "answered" || from === "stopped" || from === "fallback" || from === "stream_error";
      return { ...next, phase: keep && from ? from : resting(s) };
    }

    case "ENTITLEMENT": {
      if (a.entitled) {
        if (s.phase !== "paywall") return s;
        const next = { ...s, paywall: null };
        if (s.scope === "game" && s.analysis.status !== "done") return { ...next, phase: "not_ready" };
        return afterIdle(next, resting(next));
      }
      // Membership ended while the page is open: the answer in progress stops where it is (the hook aborts it).
      let entries = s.entries;
      if (s.active !== null) {
        const index = activeTurnIndex(s, s.active);
        if (index >= 0) entries = withTurn(s, index, { status: "stopped", endedAt: a.now, statusLabel: null });
      }
      return {
        ...s,
        entries,
        active: null,
        request: null,
        limit: null,
        phase: "paywall",
        paywall: { reason: a.reason ?? s.paywall?.reason ?? "expired", trigger: "entitlement_event", sheetOpen: true },
      };
    }

    case "ANALYSIS_PROGRESS":
      return { ...s, analysis: { ...s.analysis, pct: Math.max(0, Math.min(100, Math.round(a.pct))) } };

    case "ANALYSIS_DONE": {
      const next = { ...s, analysis: { status: "done" as const, pct: 100 } };
      return s.phase === "not_ready" ? afterIdle(next, resting(next)) : next;
    }

    case "RECOVER": {
      const m = a.message;
      if (m.role !== "coach") return s;
      const index = s.entries.findIndex((e) => e.type === "turn" && e.coachMessageRef === m.ref);
      if (index < 0) return s;
      const turn = s.entries[index] as CoachTurn;
      if (turn.status === "pending" || turn.status === "streaming" || turn.status === "complete") return s;
      if (m.status === "streaming" || m.status === "failed") return s;
      // Round 9 item J (run 8: Stop after the first sentence, then the bubble silently became the whole answer): a turn
      // the member stopped keeps what it showed; Try again is the way to the rest.
      if (turn.memberStopped && turn.status === "stopped") return s;
      const status: CoachTurn["status"] = m.status === "complete" ? "complete" : m.status === "fallback" ? "fallback" : "stopped";
      const sentences: CoachTurnSentence[] = m.sentences.filter((x) => x.v).map((x, i) => ({ i, text: x.t, verified: true as const, checks: x.c ?? [] }));
      const entries = withTurn(s, index, {
        status,
        sentences,
        annotations: m.annotations && sentences.length > 0 ? [{ ...m.annotations, i: sentences.length - 1 }] : [],
        fallback: m.fallback,
        error: null,
        done: { verified: m.verified, counted: false, truncated: false, stopped: m.status === "aborted" },
      });
      const last = index === s.entries.length - 1;
      const phase = last && (s.phase === "stream_error" || s.phase === "stopped")
        ? status === "complete" ? "answered" : status === "fallback" ? "fallback" : "stopped"
        : s.phase;
      return { ...s, entries, phase };
    }

    case "DISMISS_SHEET":
      return s.paywall ? { ...s, paywall: { ...s.paywall, sheetOpen: false } } : s;

    case "REOPEN_SHEET":
      // The footer's "Renew" after "Not now" (verify-2 UI-7): the dismissed sheet comes back, nothing else changes.
      return s.paywall && !s.paywall.sheetOpen ? { ...s, paywall: { ...s.paywall, sheetOpen: true } } : s;

    case "ENGINE_LINE": {
      // §4.2.3 / §4.6: a secondary row that adds a local engine message; the sheet stays (only "Not now" closes it),
      // so Renew is still one tap away. A second tap adds nothing.
      if (!s.paywall || !s.engineLine || s.entries.at(-1)?.type === "engine_note") return s;
      const note: CoachEngineNote = { type: "engine_note", id: `engine-${s.entries.length}`, engineLine: s.engineLine, createdAt: a.now };
      return { ...s, entries: [...s.entries, note] };
    }

    case "SHOW_ON_BOARD":
      if (a.annotation === null || s.shown?.key === a.key) return { ...s, shown: null };
      return { ...s, shown: { key: a.key, annotation: a.annotation } };

    case "CLEAR_WHATIF":
      return s.whatIf ? { ...s, whatIf: null } : s;

    case "CLEAR_NOTICE":
      return s.notice ? { ...s, notice: null } : s;

    case "CLEAR_HELD":
      return s.held ? { ...s, held: null } : s;

    case "RESET":
      return initCoach(a.init);
  }
}

function httpError(s: CoachState, index: number, e: CoachHttpFailure, now: number): CoachState {
  const turn = s.entries[index] as CoachTurn;
  switch (e.code) {
    case "aborted":
      return s; // Stop already moved the screen on
    case "unauthorized": {
      // The session flow (SessionExpiredModal) runs from reactToApiError; the question goes back into the input.
      const next = dropTurn(s, index);
      return afterIdle(next, resting(next));
    }
    case "subscription_required":
    case "payment_update_required": {
      const next = dropTurn(s, index);
      const reason = e.code === "payment_update_required" ? "payment_failed" : subscriptionReason(e.reason ?? (e.details?.reason as string | undefined));
      return { ...next, phase: "paywall", limit: null, paywall: { reason, trigger: "http_402", sheetOpen: true } };
    }
    case "in_flight": {
      // Another tab is answering: resend the SAME clientId after `retryAfterSec` (§4.2.3). Round 9 clean-up (item 3,
      // two tabs: the second tab gave up after two resends while the first tab's answer was still streaming, and its
      // question vanished): it keeps waiting, with the note, until that answer ends (the server ends every answer
      // within 45 s; a dead one is swept after 90 s), and only gives up after IN_FLIGHT_WAIT_MS from its first send.
      const until = now + Math.max(1, e.retryAfterSec ?? 2) * 1000;
      return { ...s, phase: "in_flight", limit: { kind: "in_flight", until, resend: until - turn.startedAt < IN_FLIGHT_WAIT_MS } };
    }
    case "conflict": {
      const reason = e.reason ?? (e.details?.reason as string | undefined);
      if (reason === "analysis_not_done") {
        const next = dropTurn(s, index);
        return { ...next, phase: "not_ready", analysis: { status: "running", pct: s.analysis.pct } };
      }
      // `already_completed` (CO-4 on an answer that finished meanwhile): the hook reads CO-5 and RECOVERs it.
      const entries = withTurn(s, index, { status: "failed", error: { code: "conflict", retryable: false }, endedAt: now });
      return afterIdle({ ...s, entries, active: null, request: null }, "stream_error");
    }
    case "forbidden": {
      if ((e.reason ?? e.details?.reason) !== "ai_permission_required") return failedTurn(s, index, e, now);
      const next = dropTurn(s, index);
      const held: CoachHeld = turn.retryOf
        ? { type: "retry", ref: turn.retryOf, kind: turn.kind, question: turn.question }
        : { type: "ask", ask: { kind: turn.kind, question: turn.question, chipKey: turn.chipKey ?? undefined, whatIfUci: turn.whatIfUci ?? undefined } };
      return afterIdle({ ...next, held, whatIf: null }, resting(next));
    }
    case "illegal_moves":
    case "illegal_position": {
      const next = dropTurn(s, index);
      return afterIdle({ ...next, notice: "illegal_move", whatIf: null }, resting(next));
    }
    case "not_found": {
      const next = dropTurn(s, index);
      return afterIdle({ ...next, notice: "gone" }, resting(next));
    }
    case "rate_limited": {
      const next = dropTurn(s, index);
      const sec = Math.max(1, e.retryAfterSec ?? 30);
      return { ...next, phase: "ratelimit", limit: { kind: "burst", retryAfterSec: sec, until: now + sec * 1000 } };
    }
    case "fair_use_limit": {
      const next = dropTurn(s, index);
      return { ...next, phase: "ratelimit", limit: fairUseLimit(e.details?.scope, e.details?.resetsAt, e.retryAfterSec, now) };
    }
    default:
      return failedTurn(s, index, e, now);
  }
}

/** 5xx, network, timeout, a validation error: the question stays with "Try again" (same clientId). */
function failedTurn(s: CoachState, index: number, e: CoachHttpFailure, now: number): CoachState {
  const network = e.code === "network" || e.code === "timeout" || e.code === "offline";
  const entries = withTurn(s, index, {
    status: "failed",
    error: { code: network ? "network" : "http", retryable: true },
    endedAt: now,
  });
  return afterIdle({ ...s, entries, active: null, request: null }, "stream_error");
}

// ── SSE → actions ───────────────────────────────────────────────────────────────────────────────────────────────
const FRAME_EVENTS = new Set(["meta", "status", "sentence", "annotation", "retract", "fallback", "quota", "done", "error"]);

/**
 * One SSE message of request `clientId` as an action. The JSON shape is trusted here (the server's frames are typed;
 * development builds validate them with the zod union before dispatching, AP-12); an unknown event or bad JSON is a
 * protocol error.
 */
export function frameAction(clientId: string, m: SseMessage, now: number): CoachAction {
  if (!FRAME_EVENTS.has(m.event)) return { type: "STREAM_ERROR", clientId, now, code: "protocol", retryable: true };
  let data: unknown;
  try {
    data = JSON.parse(m.data);
  } catch {
    return { type: "STREAM_ERROR", clientId, now, code: "protocol", retryable: true };
  }
  if (typeof data !== "object" || data === null) return { type: "STREAM_ERROR", clientId, now, code: "protocol", retryable: true };
  switch (m.event) {
    case "meta":
      return { type: "META", clientId, frame: data as CoachStreamFrame<"meta"> };
    case "status":
      return { type: "STATUS", clientId, frame: data as CoachStreamFrame<"status"> };
    case "sentence":
      return { type: "SENTENCE", clientId, now, frame: data as CoachStreamFrame<"sentence"> };
    case "annotation":
      return { type: "ANNOTATION", clientId, now, frame: data as CoachStreamFrame<"annotation"> };
    case "retract":
      return { type: "RETRACT", clientId, now, frame: data as CoachStreamFrame<"retract"> };
    case "fallback":
      return { type: "FALLBACK", clientId, frame: data as CoachStreamFrame<"fallback"> };
    case "quota":
      return { type: "QUOTA", clientId, now, quota: data as CoachQuota };
    case "done":
      return { type: "DONE", clientId, now, frame: data as CoachStreamFrame<"done"> };
    default: {
      const frame = data as CoachStreamFrame<"error">;
      return { type: "STREAM_ERROR", clientId, now, code: frame.code, retryable: frame.retryable === true };
    }
  }
}

// ── Selectors ───────────────────────────────────────────────────────────────────────────────────────────────────
/** A question can be sent now (chips, Enter, a board move, the explain card). */
export function canAsk(s: CoachState): boolean {
  return ASKABLE.has(s.phase) && s.online && s.limit === null && s.paywall === null && s.active === null;
}

/** The composer: input disabled while limited, in the paywall, offline or not ready; Send ↔ Stop while busy. */
export function composerView(s: CoachState): {
  inputDisabled: boolean;
  sendEnabled: boolean;
  mode: "send" | "stop";
  placeholder: "ask" | "offline" | "ended" | "paused" | "wait";
} {
  const busy = isBusy(s.phase);
  const inputDisabled =
    !s.online || s.limit !== null || s.paywall !== null || s.phase === "not_ready" || s.phase === "loading" || s.phase === "in_flight";
  return {
    inputDisabled,
    sendEnabled: busy || (!inputDisabled && canAsk(s) && sanitizeQuestion(s.draft).length > 0 && s.draft.length <= COACH_QUESTION_MAX_CHARS),
    mode: busy ? "stop" : "send",
    // A disabled box says why (verify-1 UI 12): offline, ended, a fair-use pause, a burst or another answer in flight.
    placeholder: !s.online ? "offline" : s.paywall ? "ended" : s.limit?.kind === "fair_use" ? "paused" : s.limit || s.phase === "in_flight" ? "wait" : "ask",
  };
}

/** Chips and the explain button. */
export function chipsDisabled(s: CoachState): boolean {
  return !canAsk(s);
}

/** The side that may play a what-if move: only while the coach is idle and reachable. */
export function boardMover(s: CoachState): "w" | "b" | null {
  return canAsk(s) && s.sideToMove ? s.sideToMove : null;
}

/** §4.2.3 "Board state" column. */
/**
 * The answer's annotation: every per-sentence `annotation` frame merged as the server merges them into the stored row
 * (ask.server.ts mergeAnnotations: up to 4 distinct arrows and 6 squares in sentence order, the first engine line). So
 * "Show on board" draws the same arrows during the stream as after a reload (the last frame alone may hold only a
 * square of the last sentence).
 */
export function turnAnnotation(turn: Pick<CoachTurn, "annotations">): Annotation | null {
  if (turn.annotations.length === 0) return null;
  const out: Annotation = { arrows: [], squares: [], line: null };
  for (const a of turn.annotations) {
    for (const arrow of a.arrows) if (out.arrows.length < 4 && !out.arrows.some((x) => x.from === arrow.from && x.to === arrow.to)) out.arrows.push(arrow);
    for (const sq of a.squares) if (out.squares.length < 6 && !out.squares.includes(sq)) out.squares.push(sq);
    out.line ??= a.line;
  }
  return out;
}

export function boardState(phase: CoachPhase): CoachBoardState {
  switch (phase) {
    case "explain":
      return "explain";
    case "typing":
      return "typing";
    case "sending":
    case "thinking":
    case "engine":
    case "streaming":
    case "retracting":
      return "streaming";
    case "fallback":
    case "stream_error":
      return "error";
    case "ratelimit":
    case "in_flight":
      return "ratelimit";
    case "paywall":
      return "paywall";
    default:
      return "suggested";
  }
}

/** The CoachLimitNote's data: whole seconds left for the burst and in-flight notes, the reset instant for fair use. */
export function limitView(
  s: CoachState,
  now: number,
): { kind: "burst"; seconds: number } | { kind: "in_flight"; seconds: number } | { kind: "fair_use"; scope: FairUseScope; resetsAt: string; msLeft: number } | null {
  const l = s.limit;
  if (!l) return null;
  const msLeft = Math.max(0, l.until - now);
  if (l.kind === "fair_use") return { kind: "fair_use", scope: l.scope, resetsAt: l.resetsAt, msLeft };
  return { kind: l.kind, seconds: Math.ceil(msLeft / 1000) };
}

/** The footer's left label (§4.2.8). The server pre-renders the quota label; the client overrides only two states. */
export function footerLabel(s: CoachState): string {
  if (s.paywall) return "MEMBERSHIP ENDED";
  if (s.limit?.kind === "fair_use") return "FAIR-USE PAUSE";
  return s.quota?.label ?? "ENGINE-CHECKED ANSWERS";
}

/** The request in flight (for Stop's beacon: `coachMessageRef` is null until `meta`). */
export function activeTurn(s: CoachState): CoachTurn | null {
  if (s.active === null) return null;
  const index = activeTurnIndex(s, s.active);
  return index < 0 ? null : (s.entries[index] as CoachTurn);
}

/** `↑` in an empty input: the last question typed or chosen on this screen. */
export function lastQuestion(s: CoachState): string | null {
  for (let i = s.entries.length - 1; i >= 0; i--) {
    const e = s.entries[i]!;
    if (e.type === "turn" && e.showQuestion) return e.question;
  }
  return null;
}

/**
 * Refs this screen renders from its own turns. The thread cache (CO-1 page 0, CO-2 pages, the `done` append) may hold
 * the same messages; the conversation skips cached messages whose ref is in this set, so nothing renders twice.
 */
export function liveRefs(s: CoachState): Set<string> {
  const refs = new Set<string>();
  for (const e of s.entries) {
    if (e.type !== "turn") continue;
    if (e.userMessageRef) refs.add(e.userMessageRef);
    if (e.coachMessageRef) refs.add(e.coachMessageRef);
    if (e.retryOf) refs.add(e.retryOf);
  }
  return refs;
}

/** The verified text of a turn, for the live region's one announcement, Copy and Listen. */
export function turnText(turn: Pick<CoachTurn, "sentences">): string {
  return turn.sentences.map((x) => x.text).join(" ");
}

/** A turn that died mid-stream with a message on the server: the hook reads CO-5 once online, then RECOVERs. */
export function needsRecovery(s: CoachState): string | null {
  const last = s.entries[s.entries.length - 1];
  if (!last || last.type !== "turn" || last.status !== "failed" || !last.coachMessageRef || !s.online) return null;
  return last.error?.code === "idle" || last.error?.code === "network" || last.error?.code === "conflict" ? last.coachMessageRef : null;
}
