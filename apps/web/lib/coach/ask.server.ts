// The ask pipeline (phase-07 plan §7.3–§7.6, §8.2, §8.4–§8.6, §8.9, §9.1–§9.2, §10, §11.2–§11.4; D1, D5, D14, D19):
// CO-3 `POST /api/coach/messages` and CO-4 `POST /api/coach/messages/{ref}/retry`.
//
// Pre-stream (JSON errors, no stream opened), statements in parentheses (§9.2: CO-3 ≤ 6):
//   1 viewer + member (route())                                       401 / 402
//   2 body (route(): zod CoachAsk, 32 KB)                              400 / 413
//   3 burst bucket (route(): coach-burst, COACH_LIMIT_BURST)  (1)       429 rate_limited
//   4 ‖ fair use (1) ‖ breaker (0–1, 60 s cache) ‖ context (1; general: recent games + bank, 2)
//                                                                     429 fair_use_limit · 404 · 409 analysis_not_done
//     what-if legality (chess.js)                                     422 illegal_moves
//   6 the idempotency CTE (1): sweep + thread + USER + COACH placeholder + history + earlier answer + chip reuse,
//     ALWAYS before the first model call (AP-46)                      409 in_flight
// Then the SSE body (sse-writer.ts): meta → status → … one terminal frame. Paths:
//   replay      same clientId again: the stored answer, not counted (§7.5)
//   stored      `explain` on a key moment whose stored `why` is LLM-written and verified (meta.model "stored")
//   reuse       a chip answered before at the same ply and prompt version (meta.replay true)
//   paused      the global breaker is tripped: fallback{paused} with the engine line, no model call
//   model       what-if pre-run (engine) → prompt → stream → splitter → verifier → sentence frames; tools (≤ 3 rounds,
//               ≤ 20 s); one regenerate after a failed check (retract + D14 system message); a second failure keeps
//               ≥ 2 verified sentences + the engine-line sentence (truncated) or falls back to the engine line.
// Only sentences that pass verifySentence() are ever written to the stream (R-VER-01). Deadlines: first sentence 20 s
// (else fallback{timeout}), whole answer 45 s (truncated, or fallback{timeout} with nothing verified). A stop (the
// client went away with `supportsCancellation`, or the CO-9 beacon seen at a mid-stream update or before a tool
// round) aborts the model at once, writes nothing more (a beacon still gets `done{stopped:true}`) and stores the
// answer ABORTED: tokens and cost recorded, not counted (D5). The end is one transaction (message, thread, usage,
// spend), then the quota frame read after the charge, then `done`. Telemetry runs in after() once the stream ends.
import { Chess } from "chess.js";
import type { CoachSentence as Sentence } from "@repo/contracts/http/coach";
import type {
  CoachAsk,
  CoachFallbackView,
  CoachStreamFrame,
  EngineLine,
  FallbackReason,
  PlyView,
} from "@repo/contracts/http/coach";
import { COACH_SENTENCE_MAX } from "@repo/contracts/http/coach";
import { epdOf } from "@repo/chess-analysis/board";
import { type Color, decodeMove } from "@repo/chess-analysis/codec";
import {
  allowedOpeningsOf,
  buildGameFacts,
  buildGeneralFacts,
  buildGeneralScope,
  buildTurnFacts,
  evalFact,
  buildVerifyScope,
  replayOf,
  type CoachGameInput,
  type GeneralFacts,
  type GeneralInput,
  type GameFacts,
  type ToolResultInput,
  type TurnInput,
  type WhatIfInput,
} from "@repo/chess-analysis/coach/facts";
import { engineLine, engineLineMoves, type EngineLineView } from "@repo/chess-analysis/coach/engine-line";
import { evalPhrase, formatEval, judgementName } from "@repo/chess-analysis/coach/words";
import { SentenceSplitter } from "@repo/chess-analysis/text/sentences";
import { typedWhatIf, whatIfWithoutEngine, type TypedWhatIf } from "@repo/chess-analysis/coach/whatif";
import { Prisma } from "@repo/db";
import { verifySentence, type Check, type Failure, type VerifyScope } from "@repo/chess-analysis/verify/index";
import type { ChatMessage, PriceTable, TokenUsage } from "@repo/contracts/internal/openrouter";
import { parseSwitch, ZERO_USAGE } from "@repo/contracts/internal/openrouter";
import { COACH_SENTENCES_MAX } from "@repo/db/json";
import { ApiError } from "@/lib/api/api-error";
import type { Viewer } from "@/lib/auth/viewer";
import type { FlagValues } from "@/lib/flags";
import type { GamesDb, SqlTransaction } from "@/lib/games/snapshot.server";
import { rawDb, rawTransaction } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { withSentry } from "@/lib/sentry/lazy";
import { coachBreaker, type Breaker, type BreakerState } from "./breaker.server";
import { fallbackText } from "./copy";
import { assertCoachEnabled, gamePlyView, GENERAL_SUBJECT, generalPlyView, loadCoachGame, loadRecentGames, recentGameInput, type CoachGame } from "./context.server";
import { loadCoachWeakness } from "./weakness.server";
import { workerEngine, type EngineClient, type EngineResult } from "./engine-client";
import { coachFaults, type CoachFaults } from "./faults";
import type { LlmFinal, LlmProvider, LlmRequest } from "./llm/types";
import { LlmConfigError, LlmError } from "./llm/types";
import {
  isUniqueViolation,
  loadBankStats,
  loadPriorByClientId,
  loadRetryTarget,
  midStreamSql,
  answerByClientId,
  newRef,
  openingLookupSql,
  persistFinal,
  historyPairsOf,
  isStaleStream,
  retryClaimSql,
  runPrestream,
  stopProbeSql,
  stopRequested,
  type FinalRecord,
  type HistoryRow,
  type MessageKindDb,
  type StoredAnswer,
} from "./persist.server";
import { answerCost, chargeTokens, modelPrices } from "./pricing";
import { afterDropped, assemblePrompt, DRAFT_DROP_LIMIT, draftVerdict, LIST_MARKER_RE, generalTurnMessage, PROMPT_CANARY, PROMPT_VERSION, regenerateMessage, turnMessage, type CacheTtl } from "./prompt";
import { chatChargeSql, fairUseError, loadQuota, type QuotaResult } from "./quota.server";
import { captureCoachServerEvent, coachCount, coachDistribution, coachRequestSpan, coachSpan, coachSpanDone, reportBreakerTripped, reportCostUnknown, reportZeroCacheRead, type SpanSetter } from "./telemetry.server";
import {
  appendToolRound,
  COACH_TOOLS,
  MAX_TOOL_CALLS_PER_ROUND,
  runTools,
  storedEvalOf,
  TOOL_NAMES,
  tooManyToolsOutcome,
  type OpeningRow,
  type ToolContext,
  type ToolName,
  type ToolOutcome,
} from "./tools";
import { createSseWriter, type SseWriter } from "./sse-writer";

type Db = Pick<GamesDb, "$queryRaw" | "$executeRaw">;

// ── Settings and dependencies ──────────────────────────────────────────────────────────────────────────────────
/** §7.4 "Deadlines" and "Tool loop". */
export type AskTimeouts = { firstSentenceMs: number; totalMs: number; toolBudgetMs: number; stopPollMs?: number };
/**
 * FIX-C round 6 (run 4: Stop showed STOPPED but the server finished and counted the answer): on Vercel a client's
 * disconnect does not reach the function, so the Stop beacon (`stopRequestedAt`) is polled this often for the whole
 * stream (it was read only every MID_STREAM_EVERY sentences: a 2-sentence answer was never stopped).
 */
export const STOP_POLL_MS = 600;
export const ASK_TIMEOUTS: AskTimeouts = { firstSentenceMs: 20_000, totalMs: 45_000, toolBudgetMs: 20_000 };
export const MAX_TOOL_ROUNDS = 3;
/** A mid-stream UPDATE … RETURNING "stopRequestedAt" every this many sentences (D19). */
export const MID_STREAM_EVERY = 3;
/** How often a re-sent question (same clientId) polls its answer while that answer streams (FIX-C round 6). */
export const SAME_CLIENT_POLL_MS = 300;
/** The retry-after of a 409 `in_flight` (one answer at a time). */
export const IN_FLIGHT_RETRY_SEC = 2;

export type AskDeps = {
  db: Db;
  tx: SqlTransaction;
  /** The LLM provider (lazy: lib/coach/llm is server-only). Throws LlmConfigError when misconfigured. */
  llm: () => Promise<LlmProvider>;
  /** COACH_SYSTEM_CACHE_TTL (D21). */
  cacheTtl: () => Promise<CacheTtl>;
  engine: EngineClient;
  breaker: Breaker;
  prices: () => PriceTable | null;
  timeouts: AskTimeouts;
  perf: () => number;
};

/** The production dependencies (the LLM module is imported lazily: it is server-only). */
export function defaultAskDeps(): AskDeps {
  return {
    db: rawDb(prisma),
    tx: rawTransaction(prisma),
    llm: async () => (await import("./llm")).getLlm(),
    cacheTtl: async () => (await import("./llm")).systemCacheTtl(),
    engine: workerEngine,
    breaker: coachBreaker,
    prices: () => modelPrices().table,
    timeouts: ASK_TIMEOUTS,
    perf: () => performance.now(),
  };
}

let depsOverride: Partial<AskDeps> | null = null;

/** The dependencies of this request: production ones, with a test's overrides (deadlines, engine) when set. */
export function askDeps(): AskDeps {
  return { ...defaultAskDeps(), ...depsOverride };
}

/** Tests only: replaces some dependencies (e.g. short deadlines); returns the restore function. */
export function setAskDepsForTests(overrides: Partial<AskDeps> | null): () => void {
  const previous = depsOverride;
  depsOverride = overrides;
  return () => {
    depsOverride = previous;
  };
}

/** What the route hands the pipeline (route()'s ctx, narrowed). */
export type AskCtx = {
  req: { headers: Pick<Headers, "get">; signal: AbortSignal };
  viewer: Viewer;
  now: Date;
  requestId: string;
  after: (task: () => unknown) => void;
};

// ── The stream's view of the question ──────────────────────────────────────────────────────────────────────────
type Scope = "game" | "general";

type Question = {
  scope: Scope;
  kind: CoachAsk["kind"];
  chipKey: string | null;
  ply: number;
  text: string;
  whatIfUci: string | null;
};

type Context = {
  scope: Scope;
  game: CoachGame | null;
  /** General thread: the recent games, the bank, and the newest game the board shows. */
  general: { input: GeneralInput; latest: CoachGame | null; plyView: PlyView | null } | null;
  askedFen: string;
  userColor: Color;
  engineLine: EngineLineView | null;
};

type StoredAnnotations = Omit<CoachStreamFrame<"annotation">, "i">;

type Prepared = {
  viewer: Viewer;
  flags: FlagValues;
  question: Question;
  context: Context;
  quota: QuotaResult;
  breaker: BreakerState;
  faults: CoachFaults;
  threadId: bigint;
  meta: CoachStreamFrame<"meta">;
  coachMessageId: bigint;
  history: HistoryRow[];
  /** CO-3 chip reuse. */
  reuse: { sentences: Sentence[]; annotations: StoredAnnotations | null } | null;
  retry: boolean;
  startedAt: number;
  /** Ends the `coach.request` root span (§10.2) with the answer's outcome, once the stream is done. */
  endRequest: SpanSetter;
  /** FIX-C: the pre-stream steps' durations (Server-Timing). */
  timing?: PrestreamTiming;
};

/** What the after() telemetry reads once the stream has ended. */
export type AnswerOutcome = {
  status: "complete" | "fallback" | "failed" | "aborted";
  stopSource: "client" | "beacon" | "deadline" | null;
  verified: boolean;
  truncated: boolean;
  counted: boolean;
  replay: boolean;
  stored: boolean;
  sentences: number;
  toolRounds: number;
  regenerated: boolean;
  failedRules: string[];
  failedAttempts: { rules: string[]; attempt: number }[];
  model: string | null;
  requestedModel: string | null;
  tokens: TokenUsage;
  costMicroUsd: number;
  latencyMs: number;
  firstSentenceMs: number | null;
  fallbackReason: FallbackReason | null;
  refusalCategory: string | null;
  tools: { tool: ToolName; ms: number; cached: boolean; ok: boolean; source: ToolOutcome["source"] }[];
  reasoning: boolean;
  /** The provider that answered, whether prompt caching was asked for, and the thread's earlier Q&A pairs (§9.1). */
  provider: string | null;
  promptCache: boolean;
  historyPairs: number;
};

// ── Small helpers ──────────────────────────────────────────────────────────────────────────────────────────────
const KIND_DB: Readonly<Record<CoachAsk["kind"], MessageKindDb>> = { chip: "CHIP", typed: "TYPED", whatif: "WHATIF", explain: "EXPLAIN" };
const KIND_WIRE: Readonly<Record<MessageKindDb, CoachAsk["kind"]>> = { CHIP: "chip", TYPED: "typed", WHATIF: "whatif", EXPLAIN: "explain" };

function legalUci(fen: string, uci: string): { san: string; fen: string } | null {
  try {
    const mv = new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return { san: mv.san, fen: mv.after };
  } catch {
    return null;
  }
}

function engineLineWire(line: EngineLineView | null): EngineLine | null {
  return line ? { fen: line.fen, moveNo: line.moveNo, sideToMove: line.sideToMove, san: line.san, uci: line.uci, evalText: line.evalText } : null;
}

/**
 * FIX-C: whether the question is about something the position's engine line does not show: a move it does not
 * contain, or the opening, a plan for the week, an earlier game.
 */
export function questionNamesOtherMove(question: string, line: EngineLineView | null, related: readonly string[] = []): boolean {
  if (!line) return false;
  if (/\bopening\b|\bstudy\b|\bweek\b|\bsame game\b|\blast game\b|\bgames\b/i.test(question)) return true;
  const named = [...question.matchAll(/(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8])/g)].map((m) => m[0]);
  // The game's own moves at the asked ply ("Why was 19.Qd2 a miss?") are what the engine line answers.
  const inLine = new Set([...line.san, ...related].map((x) => x.replace(/[+#]+$/, "")));
  return named.some((x) => !inLine.has(x));
}

function fallbackView(reason: FallbackReason, line: EngineLineView | null, san: string | null, unrelated = false): CoachFallbackView {
  return {
    reason,
    text: fallbackText(reason, line ? { moves: engineLineMoves(line), evalText: line.evalText } : null, san, unrelated),
    engineLine: engineLineWire(line),
  };
}

function storedEval(r: EngineResult): number | null {
  if (!r.ok) return null;
  const l = r.result.lines[0];
  return l ? storedEvalOf(l) : null;
}

function reportSentry(message: string, level: "warning" | "error", tags: Record<string, string>): void {
  withSentry((Sentry) => Sentry.captureMessage(message, { level, tags }));
}

// ── Context ────────────────────────────────────────────────────────────────────────────────────────────────────
async function loadContext(db: Db, viewer: Viewer, q: { scope: Scope; gameRef?: string | undefined; ply: number }, now: Date): Promise<Context> {
  if (q.scope === "game") {
    const game = q.gameRef ? await loadCoachGame(db, viewer, q.gameRef) : null;
    if (!game) throw new ApiError("not_found");
    if (game.analysis.status !== "done") throw new ApiError("conflict", { details: { reason: "analysis_not_done" } });
    const r = replayOf(game.input);
    if (q.ply > r.san.length) throw new ApiError("validation_failed", { fields: { ply: `This game has ${r.san.length} plies` } });
    const view = gamePlyView(game, { ply: q.ply, explain: false, legendChip: false });
    return { scope: "game", game, general: null, askedFen: r.fens[q.ply] as string, userColor: game.userColor, engineLine: view?.engineLine ?? null };
  }
  // P6 (merged): the member's Weakness Profile through P6's own reader (lib/coach/weakness.server.ts), null with the
  // `weakness` flag off or no profile; the board's chips get the study chip from the same answer.
  const [recent, bank, weakness] = await Promise.all([loadRecentGames(db, viewer, now, 5), loadBankStats(db, viewer.id, now), loadCoachWeakness(db, viewer, now)]);
  const latest = recent.games[0] ?? null;
  const plyView = generalPlyView(latest, recent.bestThisWeek, undefined, weakness !== null);
  const input: GeneralInput = { recentGames: recent.games.map(recentGameInput), weakness, bank };
  return {
    scope: "general",
    game: null,
    general: { input, latest, plyView },
    askedFen: plyView?.position.fen ?? new Chess().fen(),
    userColor: latest?.userColor ?? "w",
    engineLine: plyView?.engineLine ?? null,
  };
}

/** FIX-C: the verifier scope of a question from its context alone (no tool results): stored text is re-checked in it. */
function contextScope(context: Context, question: Question): VerifyScope {
  if (context.game) {
    return buildVerifyScope(context.game.input, { ply: question.ply, question: { kind: question.kind, text: question.text } }, { canary: PROMPT_CANARY });
  }
  return buildGeneralScope(context.general!.input, context.askedFen, context.userColor, { canary: PROMPT_CANARY });
}

/** FIX-C: re-verifies one stored sentence against the current verifier (the checks it carries now). */
function recheckWith(context: Context, question: Question): (text: string) => { ok: boolean; checks: Sentence["c"] } {
  const scope = contextScope(context, question);
  return (text) => {
    const r = verifySentence(text, scope);
    return r.ok ? { ok: true, checks: r.checks.slice(0, 12).map((c) => ({ san: c.san.slice(0, 10), source: c.source })) } : { ok: false, checks: [] };
  };
}

/** FIX-C (staging run 1 M3): the verified Mistake Bank text of the member's mistake at this game ply, if any. */
async function bankTextAt(db: Db, userId: bigint, gameId: bigint, ply: number): Promise<string[]> {
  try {
    const rows = await db.$queryRaw<{ texts: unknown }[]>(
      Prisma.sql`SELECT texts FROM mistakes WHERE "userId" = ${userId} AND "lastGameId" = ${gameId} AND "lastPly" = ${ply}::smallint
                  AND texts IS NOT NULL AND "textVerifiedAt" IS NOT NULL AND "hiddenAt" IS NULL LIMIT 1`,
    );
    const t = rows[0]?.texts as { wrong?: unknown; correct?: unknown; cost?: unknown } | undefined;
    if (!t) return [];
    const out: string[] = [];
    for (const part of [t.wrong, t.correct, t.cost]) {
      if (typeof part !== "string" || !part.trim()) continue;
      const sp = new SentenceSplitter();
      out.push(...sp.push(part), ...sp.flush());
    }
    return out.map((x) => x.trim()).filter(Boolean).slice(0, COACH_SENTENCES_MAX);
  } catch {
    return [];
  }
}

// ── CO-3 ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** CO-3: pre-stream checks, the idempotency CTE, then the SSE Response. */
export function handleAsk(ctx: AskCtx, body: CoachAsk, deps: AskDeps): Promise<Response> {
  return coachRequestSpan(ctx, { retry: false, scope: body.scope, kind: body.kind }, (endRequest) => askInner(ctx, body, deps, endRequest));
}

async function askInner(ctx: AskCtx, body: CoachAsk, deps: AskDeps, endRequest: SpanSetter): Promise<Response> {
  const startedAt = deps.perf();
  const viewer = ctx.viewer;
  const flags = await assertCoachEnabled(viewer);
  const flagsAt = deps.perf();
  let readsAt = flagsAt;
  const scope: Scope = body.scope;
  const question: Question = {
    scope,
    kind: body.kind,
    chipKey: body.chipKey ?? null,
    ply: scope === "game" ? (body.ply ?? 0) : 0,
    text: body.question,
    whatIfUci: body.whatIfUci ?? null,
  };
  // §10.2: `coach.prestream` (children `coach.usage`, `coach.context`, `coach.insert`; the rate limit ran in route()).
  const { quota, breaker, context, pre } = await coachSpan("coach.prestream", { scope, kind: question.kind, retry: false }, async () => {
    const [quota, breaker, context] = await Promise.all([
      coachSpan("coach.usage", {}, () => loadQuota(deps.db, viewer, ctx.now)),
      deps.breaker.state(ctx.now),
      coachSpan("coach.context", { scope }, () => loadContext(deps.db, viewer, { scope, gameRef: body.gameRef, ply: question.ply }, ctx.now)),
    ]);
    readsAt = deps.perf();
    if (quota.reached) {
      // A resent POST of the question that reached the cap (the response was lost) replays its stored answer at no
      // cost; only a new question gets the 429.
      const prior = await loadPriorByClientId(deps.db, viewer.id, body.clientId);
      if (prior) return { quota, breaker, context, pre: { kind: "prior" as const, threadRef: prior.threadRef, answer: prior.answer } };
      const reached = quota.reached;
      ctx.after(() => captureCoachServerEvent("coach_quota_reached", { scope: reached.scope, period: quota.period }, viewer.ref));
      throw fairUseError(reached);
    }
    if (question.whatIfUci && !legalUci(context.askedFen, question.whatIfUci)) {
      throw new ApiError("illegal_moves", { details: { at: 0 }, fields: { whatIfUci: "Not a legal move in this position" } });
    }
    const game = context.game;
    try {
      const pre = await coachSpan("coach.insert", {}, () =>
        runPrestream(deps.db, {
          userId: viewer.id,
          clientId: body.clientId,
          now: ctx.now,
          thread: game
            ? { ref: newRef(), kind: "GAME", subjectKey: game.ref, gameId: game.gameId }
            : { ref: newRef(), kind: "GENERAL", subjectKey: GENERAL_SUBJECT, gameId: null },
          userRef: newRef(),
          coachRef: newRef(),
          kind: KIND_DB[question.kind],
          chipKey: question.chipKey,
          ply: scope === "game" ? question.ply : null,
          fen: context.askedFen.slice(0, 100),
          whatIfUci: question.whatIfUci,
          question: question.text,
          promptVersion: PROMPT_VERSION,
        }),
      );
      return { quota, breaker, context, pre };
    } catch (err) {
      if (isUniqueViolation(err, "coach_messages_streaming_key")) throw new ApiError("in_flight", { retryAfterSec: IN_FLIGHT_RETRY_SEC });
      throw err;
    }
  });
  if (pre.kind === "busy") throw new ApiError("in_flight", { retryAfterSec: IN_FLIGHT_RETRY_SEC });
  if (pre.kind === "prior") {
    // FIX-C round 6 (run 4: headers 10-17 s late; the client now re-sends the same clientId after 4 s): the same
    // question while its answer still streams waits for that answer and replays it (never a second model call).
    if (pre.answer?.status === "STREAMING") {
      const until = deps.perf() + deps.timeouts.totalMs + 5_000;
      while (pre.answer?.status === "STREAMING" && deps.perf() < until) {
        await new Promise((r) => setTimeout(r, SAME_CLIENT_POLL_MS));
        pre.answer = await answerByClientId(deps.db, viewer.id, body.clientId);
      }
    }
    if (!pre.answer || pre.answer.status === "STREAMING") throw new ApiError("in_flight", { retryAfterSec: IN_FLIGHT_RETRY_SEC });
    // FIX-C (staging run 1 M4): the same question again after a Stop (or a failure) before any verified text is a
    // new attempt at it, not a replay of "stopped": it runs as CO-4 on the same answer row.
    if ((pre.answer.status === "ABORTED" || pre.answer.status === "FAILED") && !pre.answer.sentences.some((x) => x.v)) {
      return retryInner(ctx, pre.answer.ref, deps, endRequest);
    }
    endRequest({ status: "replay" });
    // A replay of an answer stored under an older prompt (and verifier) version is re-checked sentence by sentence.
    const recheck = pre.answer.promptVersion === PROMPT_VERSION ? () => ({ ok: true, checks: undefined }) : recheckWith(context, question);
    return replayResponse(ctx, pre.threadRef, pre.answer, quota, question, deps, recheck);
  }
  return openStream(
    {
      viewer,
      flags,
      question,
      context,
      quota,
      breaker,
      faults: coachFaults(ctx.req.headers),
      threadId: pre.threadId,
      meta: { threadRef: pre.threadRef, userMessageRef: pre.userMessageRef, coachMessageRef: pre.coachMessageRef, model: "llm", replay: false },
      coachMessageId: pre.coachMessageId,
      history: pre.history,
      reuse: pre.reuse
        ? { sentences: pre.reuse.sentences, annotations: pre.reuse.annotations ? { arrows: pre.reuse.annotations.arrows, squares: pre.reuse.annotations.squares, line: pre.reuse.annotations.line } : null }
        : null,
      retry: false,
      startedAt,
      endRequest,
      timing: { flags: flagsAt - startedAt, reads: readsAt - flagsAt, insert: deps.perf() - readsAt },
    },
    ctx,
    deps,
  );
}

// ── CO-4 ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** CO-4: the same pipeline on the original question, the same thread and the same coachMessageRef. */
export function handleRetry(ctx: AskCtx, ref: string, deps: AskDeps): Promise<Response> {
  return coachRequestSpan(ctx, { retry: true }, (endRequest) => retryInner(ctx, ref, deps, endRequest));
}

async function retryInner(ctx: AskCtx, ref: string, deps: AskDeps, endRequest: SpanSetter): Promise<Response> {
  const startedAt = deps.perf();
  const viewer = ctx.viewer;
  const flags = await assertCoachEnabled(viewer);
  const [target, quota, breaker] = await coachSpan("coach.prestream", { retry: true }, () =>
    Promise.all([loadRetryTarget(deps.db, viewer.id, ref), coachSpan("coach.usage", {}, () => loadQuota(deps.db, viewer, ctx.now)), deps.breaker.state(ctx.now)]),
  );
  if (!target || !target.question) throw new ApiError("not_found");
  // A live stream → 409; a dead one (STREAMING past the staleness window: the instance died) is retried (§7.4).
  if (target.status === "STREAMING" && !isStaleStream(target.createdAt, ctx.now)) throw new ApiError("in_flight", { retryAfterSec: IN_FLIGHT_RETRY_SEC });
  if (target.status === "COMPLETE") throw new ApiError("conflict", { details: { reason: "already_completed" } });
  if (quota.reached) {
    const reached = quota.reached;
    ctx.after(() => captureCoachServerEvent("coach_quota_reached", { scope: reached.scope, period: quota.period }, viewer.ref));
    throw fairUseError(reached);
  }
  const q = target.question;
  const scope: Scope = target.threadKind === "GENERAL" ? "general" : "game";
  const question: Question = { scope, kind: KIND_WIRE[q.kind], chipKey: q.chipKey, ply: q.ply ?? 0, text: q.text, whatIfUci: q.whatIfUci };
  const context = await coachSpan("coach.context", { scope }, () => loadContext(deps.db, viewer, { scope, gameRef: target.subjectKey, ply: question.ply }, ctx.now));
  if (question.whatIfUci && !legalUci(context.askedFen, question.whatIfUci)) throw new ApiError("illegal_moves", { details: { at: 0 } });
  let claimed = 0;
  try {
    const rows = await deps.db.$queryRaw<{ claimed: number }[]>(
      retryClaimSql({ userId: viewer.id, coachMessageId: target.coachMessageId, questionId: q.id, now: ctx.now, promptVersion: PROMPT_VERSION }),
    );
    claimed = Number(rows[0]?.claimed ?? 0);
  } catch (err) {
    if (isUniqueViolation(err, "coach_messages_streaming_key")) throw new ApiError("in_flight", { retryAfterSec: IN_FLIGHT_RETRY_SEC });
    throw err;
  }
  if (claimed === 0) throw new ApiError("in_flight", { retryAfterSec: IN_FLIGHT_RETRY_SEC });
  return openStream(
    {
      viewer,
      flags,
      question,
      context,
      quota,
      breaker,
      faults: coachFaults(ctx.req.headers),
      threadId: target.threadId,
      meta: { threadRef: target.threadRef, userMessageRef: q.ref, coachMessageRef: target.coachMessageRef, model: "llm", replay: false },
      coachMessageId: target.coachMessageId,
      history: target.history,
      reuse: null,
      retry: true,
      startedAt,
      endRequest,
    },
    ctx,
    deps,
  );
}

// ── Replay of an idempotent repeat (§7.5) ──────────────────────────────────────────────────────────────────────
/**
 * FIX-C (staging runs 2-3: two ~10.8 s waits for the response headers): the pre-stream steps are timed one by one
 * (`Server-Timing`: flags, reads, insert, prestream) and a slow pre-stream (> 2 s) is logged with its breakdown, so the
 * owner can see on dev whether the time goes to a cold function, the database (Neon waking up) or the insert.
 */
export const PRESTREAM_SLOW_MS = 2_000;
type PrestreamTiming = { flags: number; reads: number; insert: number };
function sseResponse(writer: SseWriter, timing: number, parts?: PrestreamTiming): Response {
  const r = (x: number) => Math.round(x * 10) / 10;
  const extra = parts ? `, flags;dur=${r(parts.flags)}, reads;dur=${r(parts.reads)}, insert;dur=${r(parts.insert)}` : "";
  if (timing > PRESTREAM_SLOW_MS) {
    logger.warn("coach.prestream_slow", { prestream_ms: Math.round(timing), ...(parts ? { flags_ms: Math.round(parts.flags), reads_ms: Math.round(parts.reads), insert_ms: Math.round(parts.insert) } : {}) });
  }
  return new Response(writer.stream, { status: 200, headers: { "Server-Timing": `prestream;dur=${r(timing)}${extra}` } });
}

async function replayResponse(
  ctx: AskCtx,
  threadRef: string,
  answer: StoredAnswer,
  quota: QuotaResult,
  question: Question,
  deps: AskDeps,
  recheck: (text: string) => { ok: boolean; checks: Sentence["c"] },
): Promise<Response> {
  const started = deps.perf();
  const writer = createSseWriter();
  const model = answer.status === "FALLBACK" ? "template" : "llm";
  writer.send("meta", { threadRef, userMessageRef: answer.userRef, coachMessageRef: answer.ref, model, replay: true });
  writer.send("status", { phase: "writing" });
  // FIX-C: a stored answer is replayed only sentence by sentence as it passes TODAY's verifier (older, laxer checks
  // never reach the member again); its chips are the checks of this run.
  const shown = answer.sentences
    .filter((s) => s.v)
    .map((s) => ({ s, r: recheck(s.t.slice(0, COACH_SENTENCE_MAX)) }))
    .filter((x) => x.r.ok);
  shown.forEach(({ s, r }, i) => writer.send("sentence", { i, text: s.t.slice(0, COACH_SENTENCE_MAX), verified: true, checks: r.checks ?? s.c ?? [] }));
  if (answer.annotations && shown.length > 0 && (answer.annotations.arrows.length > 0 || answer.annotations.squares.length > 0 || answer.annotations.line)) {
    writer.send("annotation", { i: shown.length - 1, arrows: answer.annotations.arrows, squares: answer.annotations.squares, line: answer.annotations.line });
  }
  if (answer.fallback) writer.send("fallback", { reason: answer.fallback.reason, text: answer.fallback.text, engineLine: answer.fallback.engineLine });
  if (answer.status === "FAILED" && shown.length === 0 && !answer.fallback) {
    writer.send("error", { code: "upstream_error", retryable: true });
  } else {
    writer.send("quota", quota.quota);
    writer.send("done", { verified: answer.verified, counted: false, truncated: answer.status === "ABORTED" || answer.status === "FAILED", stopped: answer.status === "ABORTED" });
  }
  ctx.after(() =>
    captureCoachServerEvent(
      "coach_answer_completed",
      completedProps({ ...emptyOutcome(), status: "complete", verified: answer.verified, replay: true, sentences: shown.length, latencyMs: Math.round(deps.perf() - started) }, question, quota),
      ctx.viewer.ref,
    ),
  );
  return sseResponse(writer, deps.perf() - started);
}

/** COACH_PROMPT_CACHE as the OpenRouter provider reads it (on by default; a bad value counts as on, as there). */
function promptCacheOn(): boolean {
  try {
    return parseSwitch("COACH_PROMPT_CACHE", process.env.COACH_PROMPT_CACHE, true);
  } catch {
    return true;
  }
}

function emptyOutcome(): AnswerOutcome {
  return {
    status: "complete",
    stopSource: null,
    verified: false,
    truncated: false,
    counted: false,
    replay: false,
    stored: false,
    sentences: 0,
    toolRounds: 0,
    regenerated: false,
    failedRules: [],
    failedAttempts: [],
    model: null,
    requestedModel: null,
    tokens: { ...ZERO_USAGE },
    costMicroUsd: 0,
    latencyMs: 0,
    firstSentenceMs: null,
    fallbackReason: null,
    refusalCategory: null,
    tools: [],
    reasoning: false,
    provider: null,
    promptCache: false,
    historyPairs: 0,
  };
}

const RULES = new Set(["V1", "V2", "V3", "V4", "V5", "V6", "V7", "V8", "V9", "V10", "V11", "V12", "V13", "V14"]);
type VerifyRule = "V1" | "V2" | "V3" | "V4" | "V5" | "V6" | "V7" | "V8" | "V9" | "V10" | "V11" | "V12" | "V13" | "V14";
const rulesOf = (rules: readonly string[]) => [...new Set(rules)].filter((r): r is VerifyRule => RULES.has(r));

function completedProps(o: AnswerOutcome, q: Question, quota: QuotaResult) {
  return {
    kind: q.kind,
    scope: q.scope,
    status: o.status,
    ...(o.stopSource ? { stopSource: o.stopSource } : {}),
    verified: o.verified,
    truncated: o.truncated,
    counted: o.counted,
    replay: o.replay,
    stored: o.stored,
    sentences: Math.min(40, o.sentences),
    toolRounds: Math.min(3, o.toolRounds),
    regenerated: o.regenerated,
    failedRules: rulesOf(o.failedRules),
    ...(o.model ? { model: o.model.slice(0, 100) } : {}),
    inputTokens: o.tokens.promptTokens,
    outputTokens: o.tokens.completionTokens,
    cacheRead: o.tokens.cacheReadTokens,
    cacheWrite: o.tokens.cacheWriteTokens,
    reasoningTokens: o.tokens.reasoningTokens,
    costMicroUsd: o.costMicroUsd,
    latencyMs: o.latencyMs,
    firstSentenceMs: o.firstSentenceMs,
    reasoning: o.reasoning,
    promptVersion: PROMPT_VERSION,
    period: quota.period,
    ...(o.requestedModel && o.model && o.requestedModel !== o.model ? { fallbackFrom: o.requestedModel.slice(0, 100) } : {}),
  };
}

// ── The stream ─────────────────────────────────────────────────────────────────────────────────────────────────
/** Annotation of one sentence: arrows for the moves it names that are legal in the asked position, squares it names. */
export function sentenceAnnotation(
  text: string,
  checks: readonly Check[],
  ctx: { askedFen: string; bestSan: string | null; playedSan: string | null; playedBad: boolean; line: EngineLineView | null },
): Omit<CoachStreamFrame<"annotation">, "i"> | null {
  const arrows: CoachStreamFrame<"annotation">["arrows"] = [];
  const chess = new Chess(ctx.askedFen);
  const legal = new Map(chess.moves({ verbose: true }).map((m) => [m.san, m] as const));
  for (const c of checks) {
    const mv = legal.get(c.san);
    if (!mv || arrows.some((a) => a.from === mv.from && a.to === mv.to)) continue;
    const tone = c.san === ctx.bestSan ? "pv-1" : c.san === ctx.playedSan && ctx.playedBad ? "bad" : "neutral";
    arrows.push({ from: mv.from, to: mv.to, tone });
    if (arrows.length === 4) break;
  }
  const squares: string[] = [];
  for (const m of text.matchAll(/\bon ([a-h][1-8])\b/g)) if (!squares.includes(m[1]!) && squares.length < 6) squares.push(m[1]!);
  const line = ctx.line && ctx.bestSan && checks.some((c) => c.san === ctx.bestSan) ? { fen: ctx.line.fen, san: ctx.line.san, uci: ctx.line.uci } : null;
  if (arrows.length === 0 && squares.length === 0 && !line) return null;
  return { arrows, squares, line };
}

function mergeAnnotations(acc: { arrows: CoachStreamFrame<"annotation">["arrows"]; squares: string[]; line: CoachStreamFrame<"annotation">["line"] }, a: Omit<CoachStreamFrame<"annotation">, "i">) {
  for (const arrow of a.arrows) if (acc.arrows.length < 4 && !acc.arrows.some((x) => x.from === arrow.from && x.to === arrow.to)) acc.arrows.push(arrow);
  for (const sq of a.squares) if (acc.squares.length < 6 && !acc.squares.includes(sq)) acc.squares.push(sq);
  acc.line ??= a.line;
}

type AttemptOutcome =
  | { kind: "ok"; messages: ChatMessage[] }
  | { kind: "failed"; failures: Failure[]; messages: ChatMessage[]; dropped: { text: string; failures: Failure[] }[]; firstDropped: boolean }
  | { kind: "limit" }
  | { kind: "refusal"; category: string | null }
  | { kind: "max_tokens" }
  | { kind: "aborted" }
  | { kind: "error"; err: unknown };

function openStream(p: Prepared, ctx: AskCtx, deps: AskDeps): Response {
  const prestreamMs = deps.perf() - p.startedAt;
  const stop = new AbortController();
  let stopSource: AnswerOutcome["stopSource"] = null;
  let deadline: "first" | "total" | null = null;
  /** When this instance learned of the member's stop (performance clock): `coach.stop_latency_ms` runs to the persist. */
  let stopAt: number | null = null;
  const stopWith = (source: "client" | "beacon") => {
    if (stop.signal.aborted) return;
    stopSource = source;
    stopAt = deps.perf();
    writer.stop();
    stop.abort(source);
  };
  const writer = createSseWriter({ onCancel: () => stopWith("client") });
  const onClientAbort = () => stopWith("client");
  if (ctx.req.signal.aborted) onClientAbort();
  else ctx.req.signal.addEventListener("abort", onClientAbort, { once: true });

  const o = emptyOutcome();
  o.reasoning = p.flags["coach-reasoning"] === true;
  const sentences: Sentence[] = [];
  const annotations = { arrows: [] as CoachStreamFrame<"annotation">["arrows"], squares: [] as string[], line: null as CoachStreamFrame<"annotation">["line"] };
  /** Every model call of the answer (drafts, tool rounds, the regenerate), each with the cost its provider priced. */
  const calls: { usage: TokenUsage; model: string; cost: LlmFinal["cost"] }[] = [];
  const toolResults: ToolResultInput[] = [];
  const extraSans = new Set<string>();
  const openingLookups: string[] = [];
  let whatIf: WhatIfInput | null = null;
  let whatIfFacts: { san: string; pvSan: string[]; evalNum: string | null; evalWords: string | null } | null = null;
  let firstAt: number | null = null;
  /** FIX-C: a what-if typed in the question, its engine line, and the facts the model gets about it. */
  let typed: TypedWhatIf = { kind: "none" };
  let typedLine: EngineLineView | null = null;
  let typedFacts: Record<string, unknown> | null = null;

  const game = p.context.game;
  const input: CoachGameInput | null = game?.input ?? null;
  const turnInput = (): TurnInput => ({ ply: p.question.ply, question: { kind: p.question.kind, text: p.question.text }, whatIf });
  const turn = input && p.question.ply < replayOf(input).san.length ? buildTurnFacts(input, turnInput()) : null;
  const playedSan = input && p.question.ply < replayOf(input).san.length ? (replayOf(input).san[p.question.ply] as string) : null;
  const bestUci = input ? decodeMove(input.best[p.question.ply] ?? 0) : null;
  const bestSan = bestUci ? (legalUci(p.context.askedFen, bestUci)?.san ?? null) : (p.context.engineLine?.san[0] ?? null);
  const playedJudgement = input ? judgementName(input.judgements[p.question.ply] ?? 0) : null;
  const playedBad = playedJudgement !== null && ["BLUNDER", "MISTAKE", "MISS", "INACCURACY"].includes(playedJudgement);
  const generalFacts: GeneralFacts | null = p.context.general ? buildGeneralFacts({ ...p.context.general.input, openingLookups }) : null;

  const scope = (): VerifyScope => {
    let base: VerifyScope;
    if (input) base = buildVerifyScope(input, turnInput(), { toolResults, canary: PROMPT_CANARY });
    else base = buildGeneralScope({ ...p.context.general!.input, openingLookups }, p.context.askedFen, p.context.userColor, { toolResults, canary: PROMPT_CANARY });
    const allowed = new Set([...(base.allowedMoves ?? []), ...extraSans]);
    const openings = new Set([...base.allowedOpenings, ...openingLookups.flatMap((o2) => allowedOpeningsOf(o2))]);
    return { ...base, allowedMoves: [...allowed], allowedOpenings: [...openings] };
  };

  const emitSentence = (text: string, checks: readonly Check[]): void => {
    const i = sentences.length;
    // FIX-3 S2: the checked moves travel with the stored sentence, so a reopened answer marks the same chips.
    sentences.push({ t: text, v: true, c: checks.slice(0, 12).map((c) => ({ san: c.san.slice(0, 10), source: c.source })) });
    if (firstAt === null) {
      firstAt = deps.perf();
      o.firstSentenceMs = Math.round(firstAt - p.startedAt);
    }
    writer.send("sentence", { i, text, verified: true, checks: checks.slice(0, 12).map((c) => ({ san: c.san.slice(0, 10), source: c.source })) });
    const ann = sentenceAnnotation(text, checks, { askedFen: p.context.askedFen, bestSan, playedSan, playedBad, line: p.context.engineLine });
    if (ann) {
      writer.send("annotation", { i, ...ann });
      mergeAnnotations(annotations, ann);
    }
  };

  /** §10.2 "Errors": captures carry the served (else requested) model and the attempt. */
  const errorTags = (): Record<string, string> => ({ model: (o.model ?? o.requestedModel ?? "none").slice(0, 100), attempt: o.regenerated ? "2" : "1" });

  // FIX-C round 6: nothing is ever retracted (a verified sentence that reached the member is final).

  /** Every MID_STREAM_EVERY sentences: the progress row, and the beacon. */
  const midStream = async (): Promise<void> => {
    if (sentences.length === 0 || sentences.length % MID_STREAM_EVERY !== 0 || stop.signal.aborted) return;
    try {
      if (await stopRequested(deps.db, midStreamSql(p.coachMessageId, sentences))) stopWith("beacon");
    } catch {
      // A failed progress write never fails the answer (the final transaction writes it again).
    }
  };

  const llmHints = (attempt: number): LlmRequest["hints"] => ({
    ...(p.question.chipKey ? { chipKey: p.question.chipKey } : {}),
    question: p.question.text,
    ...(p.faults.llm ? { fault: p.faults.llm } : {}),
    attempt,
    fen: p.context.askedFen,
    canary: PROMPT_CANARY,
    ...(turn?.move ? { grounded: { askedMove: turn.move.san, ...(turn.move.judgement ? { label: turn.move.judgement } : {}), ...(turn.best ? { bestMove: turn.best.san } : {}) } } : {}),
    ...(p.faults.unverifiedAt !== undefined ? { unverifiedAt: p.faults.unverifiedAt } : {}),
  });

  const engine: EngineClient = p.faults.engineDown ? async () => ({ ok: false, reason: "unavailable", ms: 0 }) : deps.engine;
  // FIX-3 M5: the positions a tool's FEN may name: the game's, the asked one, the what-if's and earlier tool results'.
  const knownEpds = new Set<string>();
  const knowFen = (fen: string | null | undefined) => {
    if (!fen) return;
    try {
      knownEpds.add(epdOf(fen));
    } catch {
      // not a position
    }
  };
  knowFen(p.context.askedFen);
  if (input) for (const f of replayOf(input).fens) knowFen(f);
  if (p.question.whatIfUci) {
    const w = legalUci(p.context.askedFen, p.question.whatIfUci);
    if (w) knowFen(w.fen);
  }
  const toolCtx = (): ToolContext => ({
    knownEpds,
    scope: p.question.scope,
    game: input,
    generalFacts,
    userColor: p.context.userColor,
    engine,
    openings: async (query: string) => deps.db.$queryRaw<OpeningRow[]>(openingLookupSql(query)),
    signal: stop.signal,
  });

  /** One draft (attempt 1 or the regenerate), with its tool rounds. */
  const draft = async (llm: LlmProvider, attempt: 1 | 2, start: ChatMessage[], toolDeadline: number): Promise<AttemptOutcome> => {
    // §10.2 `coach.verify`: the sentences are checked one by one while the model streams; one span per draft.
    const verified = { sentences: 0, failedRules: [] as string[], firstAt: 0, lastAt: 0 };
    try {
      return await draftRounds(llm, attempt, start, toolDeadline, verified);
    } finally {
      if (verified.sentences > 0) {
        coachSpanDone("coach.verify", { attempt, sentences: verified.sentences, failed_rules: verified.failedRules.join(",").slice(0, 200) }, verified.firstAt, verified.lastAt);
      }
    }
  };

  const draftRounds = async (
    llm: LlmProvider,
    attempt: 1 | 2,
    start: ChatMessage[],
    toolDeadline: number,
    verified: { sentences: number; failedRules: string[]; firstAt: number; lastAt: number },
  ): Promise<AttemptOutcome> => {
    let messages = start;
    let rounds = 0;
    const dropped: { text: string; failures: Failure[] }[] = [];
    let seen = 0;
    let firstDropped = false;
    let lastDropped = false;
    const failedOutcome = (): AttemptOutcome => ({ kind: "failed", failures: dropped.flatMap((d) => d.failures), messages, dropped, firstDropped });
    for (;;) {
      const attemptCtl = new AbortController();
      const signal = AbortSignal.any([stop.signal, attemptCtl.signal]);
      const toolsLeft = rounds < MAX_TOOL_ROUNDS && deps.perf() < toolDeadline;
      const splitter = new SentenceSplitter();
      let failed: Failure[] | null = null;
      let limit = false;
      let wrote = false;
      const take = async (raw: string): Promise<boolean> => {
        // FIX-C (live run): a bare list marker ("1.", "-") the splitter cut off is not a sentence: skipped.
        if (LIST_MARKER_RE.test(raw)) return true;
        // A sentence that leans on a removed one ("That's the move …") goes with it; "Second, …" loses its list word.
        const kept = lastDropped ? afterDropped(raw) : raw;
        const leaning = kept === null;
        const text = kept ?? raw;
        if (sentences.length >= COACH_SENTENCES_MAX) {
          limit = true;
          return false;
        }
        const verifyAt = Date.now();
        const result = verifySentence(text.slice(0, COACH_SENTENCE_MAX), scope());
        if (verified.sentences === 0) verified.firstAt = verifyAt;
        verified.sentences += 1;
        verified.lastAt = Date.now();
        seen += 1;
        lastDropped = !result.ok || leaning;
        if (!result.ok || leaning) {
          // FIX-C: the failing sentence is dropped (never shown) and the draft goes on; too many drops end it.
          if (seen === 1) firstDropped = true;
          const failures = result.ok ? [{ rule: "V12" as const, token: text.slice(0, 20), reason: "leans on a removed sentence" }] : result.failures;
          dropped.push({ text: text.slice(0, COACH_SENTENCE_MAX), failures });
          verified.failedRules.push(...failures.map((f) => f.rule));
          // A draft that lost its first sentence (the answer) is never kept: it ends here, nothing more of it streams.
          if (dropped.length > DRAFT_DROP_LIMIT || firstDropped) {
            failed = failures;
            return false;
          }
          return true;
        }
        if (!result.ok) return true;
        emitSentence(text.slice(0, COACH_SENTENCE_MAX), result.checks);
        await midStream();
        return !stop.signal.aborted;
      };
      // §10.2 `llm.stream`: one span per model call (a draft, a tool round, the regenerate).
      const streamed = await coachSpan("llm.stream", { attempt, round: rounds, purpose: "chat" }, async (set): Promise<{ final: LlmFinal | null; error: unknown }> => {
        const stream = llm.stream({
          purpose: "chat",
          messages,
          tools: [...COACH_TOOLS[p.question.scope]],
          toolChoice: toolsLeft ? "auto" : "none",
          // FIX-C D: the effort (COACH_EFFORT) is always sent; the flag keeps reasoning_details across tool rounds.
          reasoningContinuity: o.reasoning,
          signal,
          hints: llmHints(attempt),
        });
        let out: LlmFinal | null = null;
        let error: unknown = null;
        try {
          outer: for await (const ev of stream) {
            if (ev.type !== "text") continue;
            if (!wrote && attempt === 1 && sentences.length === 0) {
              wrote = true;
              writer.send("status", { phase: "writing" });
            }
            for (const s of splitter.push(ev.delta)) {
              if (!(await take(s))) {
                attemptCtl.abort("verify");
                break outer;
              }
            }
          }
          out = await stream.final();
        } catch (err) {
          if (err instanceof LlmError) error = err;
          else {
            try {
              out = await stream.final();
            } catch {
              error = err;
            }
          }
        }
        set({
          model: (out?.model ?? out?.requestedModel ?? "").slice(0, 100),
          input_tokens: out?.usage.promptTokens ?? 0,
          cache_read: out?.usage.cacheReadTokens ?? 0,
          output_tokens: out?.usage.completionTokens ?? 0,
          stop_reason: out?.stop ?? (error instanceof LlmError ? `error_${error.kind}` : "error"),
          aborted_by: stopSource ?? deadline ?? (attemptCtl.signal.aborted ? "verify" : "none"),
        });
        return { final: out, error };
      });
      if (streamed.error !== null) {
        // FIX-3 M1: a call that failed after output started was billed; its estimate is charged with the answer.
        const spent = streamed.error instanceof LlmError ? streamed.error.spent : null;
        if (spent) calls.push({ usage: spent.usage, model: spent.model, cost: spent.cost });
        return { kind: "error", err: streamed.error };
      }
      const final = streamed.final;
      if (final) {
        calls.push({ usage: final.usage, model: final.model, cost: final.cost });
        o.model = final.model;
        o.requestedModel = final.requestedModel;
      }
      if (failed) return failedOutcome();
      if (limit) return { kind: "limit" };
      if (stop.signal.aborted || final?.stop === "aborted") return { kind: "aborted" };
      if (!final) return { kind: "aborted" };
      if (final.stop === "refusal") return { kind: "refusal", category: final.refusalCategory };
      if (final.stop === "tool_calls" && final.toolCalls.length > 0 && toolsLeft) {
        if (await stopRequested(deps.db, stopProbeSql(p.coachMessageId)).catch(() => false)) {
          stopWith("beacon");
          return { kind: "aborted" };
        }
        writer.send("status", { phase: "engine", label: "Checking the position with the engine" });
        const tctx = toolCtx();
        // §10.2 `coach.tool.<name>`: one span per call (an unknown name is reported as `unknown`), run concurrently.
        const outcomes = await Promise.all(
          final.toolCalls.map((c, k) =>
            k >= MAX_TOOL_CALLS_PER_ROUND ? Promise.resolve(tooManyToolsOutcome(c)) : coachSpan(`coach.tool.${(TOOL_NAMES as readonly string[]).includes(c.name) ? c.name : "unknown"}`, { round: rounds }, async (set) => {
              const [out] = await runTools([{ id: c.id, name: c.name, input: c.input }], tctx);
              set({ cached: out!.cached, source: out!.source ?? "none", ok: !out!.isError });
              return out!;
            }),
          ),
        );
        for (const t of outcomes) {
          if ((TOOL_NAMES as readonly string[]).includes(t.name)) o.tools.push({ tool: t.name as ToolName, ms: t.ms, cached: t.cached, ok: !t.isError, source: t.source });
          if (t.result) toolResults.push(t.result);
          for (const f of t.fens) knowFen(f);
          for (const s of t.sans) extraSans.add(s);
          for (const name of t.openings) if (!openingLookups.includes(name)) openingLookups.push(name);
        }
        o.toolRounds += 1;
        rounds += 1;
        if (stop.signal.aborted) return { kind: "aborted" };
        messages = appendToolRound(messages, final.message, outcomes);
        continue;
      }
      if (final.stop === "max_tokens") return { kind: "max_tokens" };
      for (const s of splitter.flush()) {
        if (!(await take(s))) {
          if (failed) return failedOutcome();
          if (limit) return { kind: "limit" };
          return { kind: "aborted" };
        }
      }
      return dropped.length > 0 ? failedOutcome() : { kind: "ok", messages };
    }
  };

  /** The answer: what-if pre-run, two drafts at most. Resolves with the terminal kind. */
  type End =
    | { kind: "complete"; truncated: boolean }
    | { kind: "fallback"; reason: FallbackReason }
    | { kind: "error"; code: "upstream_error" | "upstream_timeout" | "internal" }
    | { kind: "aborted" };

  /** The model was cut off: by a stop (the member) or by a deadline (20 s to the first sentence, 45 s in all). */
  const endFromStop = (): End => {
    if (stopSource) return { kind: "aborted" };
    return sentences.length > 0 ? { kind: "complete", truncated: true } : { kind: "fallback", reason: "timeout" };
  };

  const endFromError = (err: unknown): End => {
    if (err instanceof LlmError) {
      if (err.kind === "credits") {
        reportSentry("coach.openrouter_credits", "error", { status: String(err.status) });
        return sentences.length > 0 ? { kind: "complete", truncated: true } : { kind: "fallback", reason: "paused" };
      }
      if (err.kind === "auth") {
        reportSentry("coach.openrouter_auth", "error", { status: String(err.status) });
        return sentences.length > 0 ? { kind: "complete", truncated: true } : { kind: "fallback", reason: "upstream" };
      }
      if (sentences.length > 0) return { kind: "complete", truncated: true };
      if (err.status === 502 || err.status === 503) return { kind: "fallback", reason: "upstream" };
      reportSentry("coach.upstream_error", "warning", { status: String(err.status), kind: err.kind });
      return { kind: "error", code: err.status === 408 ? "upstream_timeout" : "upstream_error" };
    }
    withSentry((Sentry) => Sentry.captureException(err, { tags: { route: "coach.ask", ...errorTags() } }));
    return sentences.length > 0 ? { kind: "complete", truncated: true } : { kind: "error", code: "internal" };
  };

  const answer = async (): Promise<End> => {
    if (p.question.whatIfUci) {
      const san = legalUci(p.context.askedFen, p.question.whatIfUci)?.san ?? p.question.whatIfUci;
      writer.send("status", { phase: "engine", label: `Checking ${san} with the engine`.slice(0, 80) });
      const res = await engine({ v: 1, fen: p.context.askedFen, moves: [p.question.whatIfUci], multipv: 1, reqId: `whatif-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal });
      o.tools.push({ tool: "play_moves", ms: res.ms, cached: res.ok && res.result.cached, ok: res.ok, source: "worker" });
      if (!res.ok) {
        if (stop.signal.aborted) return endFromStop();
        return { kind: "fallback", reason: "engine_unavailable" };
      }
      const replyPv = res.result.lines[0]?.pvUci ?? [];
      whatIf = { uci: p.question.whatIfUci, replyPv, eval: storedEval(res) };
      if (!input) {
        const sans = [san, ...sanAfter(p.context.askedFen, p.question.whatIfUci, replyPv)];
        toolResults.push({ kind: "play", fen: p.context.askedFen, uci: [p.question.whatIfUci, ...replyPv], evalAfter: null });
        const ev = whatIf.eval;
        whatIfFacts = { san, pvSan: sans.slice(1, 7), evalNum: ev === null ? null : formatEval(ev), evalWords: ev === null ? null : evalPhrase(ev, p.context.userColor) };
      }
    } else {
      // FIX-C (staging Q6, Q4): a what-if typed in the question is read by code. An illegal move gets the reason from
      // chess.js, with no model call; a legal one gets the engine's line before the model writes a word.
      typed = p.question.kind === "typed" || p.question.kind === "chip" ? typedWhatIf(p.question.text, scope()) : { kind: "none" };
      if (typed.kind === "illegal") {
        writer.send("status", { phase: "writing" });
        emitSentence(typed.text.slice(0, COACH_SENTENCE_MAX), []);
        return { kind: "complete", truncated: false };
      }
      if (typed.kind === "legal") {
        const t = typed;
        writer.send("status", { phase: "engine", label: `Checking ${t.san} with the engine`.slice(0, 80) });
        const res = await engine({ v: 1, fen: t.fen, moves: [t.uci], multipv: 1, reqId: `whatif-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal });
        o.tools.push({ tool: "play_moves", ms: res.ms, cached: res.ok && res.result.cached, ok: res.ok, source: "worker" });
        if (res.ok) {
          const replyPv = res.result.lines[0]?.pvUci ?? [];
          const ev = storedEval(res);
          toolResults.push({ kind: "play", fen: t.fen, uci: [t.uci, ...replyPv], evalAfter: ev });
          knowFen(t.fen);
          // In the asked position the typed what-if is THE what-if: the turn facts and the verifier read it as the chip's.
          if (input && t.fen === p.context.askedFen) whatIf = { uci: t.uci, replyPv, eval: ev };
          const line = engineLine(t.fen, [t.uci, ...replyPv], ev ?? 0);
          if (line) typedLine = line;
          const sans = [t.uci, ...replyPv].length ? sanAfter(t.fen, t.uci, replyPv) : [];
          typedFacts = {
            move: t.san,
            after: t.anchor,
            legal: true,
            line: line ? engineLineMoves(line) : t.san,
            replySan: sans.slice(0, 8),
            evalAfterLine: ev === null ? null : evalFact(ev, p.context.userColor),
          };
        } else if (stop.signal.aborted) return endFromStop();
        else {
          // FIX-C round 6: the engine is unavailable. Said plainly, by code (no model call, not counted), with what the
          // position itself shows (what the move takes, check, which pieces can take the moved piece), each sentence
          // through the verifier like any other.
          toolResults.push({ kind: "play", fen: t.fen, uci: [t.uci], evalAfter: null });
          if (input && t.fen === p.context.askedFen) whatIf = { uci: t.uci, replyPv: [], eval: null };
          knowFen(t.fen);
          const said = whatIfWithoutEngine(t.fen, t.uci, p.context.userColor);
          writer.send("status", { phase: "writing" });
          let shown = 0;
          for (const text of said) {
            const r = verifySentence(text.slice(0, COACH_SENTENCE_MAX), scope());
            if (!r.ok) continue;
            emitSentence(text.slice(0, COACH_SENTENCE_MAX), r.checks);
            shown += 1;
          }
          if (shown > 0) return { kind: "complete", truncated: false };
          // Nothing the position shows passed: the model gets the move without a line, as before.
          typedFacts = { move: t.san, after: t.anchor, legal: true, line: t.san, replySan: [], evalAfterLine: null };
        }
      }
      writer.send("status", { phase: "thinking" });
    }

    let llm: LlmProvider;
    let ttl: CacheTtl;
    try {
      llm = await deps.llm();
      ttl = await deps.cacheTtl();
    } catch (err) {
      reportSentry("coach.llm_config", "error", { error: err instanceof LlmConfigError ? "config" : "unknown" });
      return { kind: "fallback", reason: "upstream" };
    }

    const facts: GameFacts | GeneralFacts = input ? buildGameFacts(input) : generalFacts!;
    const baseTurn = input
      ? turnMessage(buildTurnFacts(input, turnInput()))
      : generalTurnMessage({ question: p.question.text, kind: p.question.kind, whatIf: whatIfFacts });
    const turnMsg: ChatMessage =
      typedFacts && typeof baseTurn.content === "string"
        ? { ...baseTurn, content: `<whatif_facts>\n${JSON.stringify(typedFacts)}\n</whatif_facts>\n${baseTurn.content}` }
        : baseTurn;
    const history = historyPairsOf(p.history, (fb) => (fb.engineLine ? `${engineLineMoves(fb.engineLine)} (${fb.engineLine.evalText})` : null), PROMPT_VERSION);
    o.provider = llm.name;
    o.promptCache = promptCacheOn();
    o.historyPairs = history.length;
    const base = await coachSpan("coach.prompt", { ttl, history_pairs: history.length }, async () => assemblePrompt({ ttl, facts, history, turn: turnMsg }));
    const toolDeadline = deps.perf() + deps.timeouts.toolBudgetMs;

    const first = await draft(llm, 1, base, toolDeadline);
    let second: AttemptOutcome | null = null;
    if (first.kind === "failed") {
      const rules = first.failures.map((f) => f.rule);
      o.failedRules.push(...rules);
      o.failedAttempts.push({ rules, attempt: 1 });
      // FIX-C round 6: a draft that showed any verified sentence is the answer (never taken back); only a draft that
      // showed nothing is regenerated.
      if (draftVerdict(sentences.length, first.dropped.length, 1) === "accept") return { kind: "complete", truncated: first.dropped.length > 0 };
      o.regenerated = true;
      writer.send("status", { phase: "rechecking", label: "Re-checking the answer" });
      second = await draft(llm, 2, [...first.messages, regenerateMessage(first.failures, first.dropped)], toolDeadline);
    }
    const last = second ?? first;
    switch (last.kind) {
      case "ok":
        // A model turn that ended with nothing verifiable to show (e.g. only tool calls after the last round).
        return sentences.length > 0 ? { kind: "complete", truncated: false } : { kind: "fallback", reason: "unverified" };
      case "limit":
        return { kind: "complete", truncated: true };
      case "max_tokens":
        return sentences.length > 0 ? { kind: "complete", truncated: true } : { kind: "fallback", reason: "unverified" };
      case "aborted":
        return endFromStop();
      case "refusal":
        o.refusalCategory = (last.category ?? "content_filter").toLowerCase().replace(/[^a-z0-9_.:-]/g, "_").slice(0, 64) || "content_filter";
        // Round 6: what was shown stays (verified); the answer ends there.
        if (sentences.length > 0) return { kind: "complete", truncated: true };
        return { kind: "fallback", reason: "refusal" };
      case "error":
        return endFromError(last.err);
      case "failed": {
        const rules = last.failures.map((f) => f.rule);
        o.failedRules.push(...rules);
        o.failedAttempts.push({ rules, attempt: 2 });
        // Round 6: kept with whatever verified (nothing failing was ever shown); the fallback only when nothing was.
        if (draftVerdict(sentences.length, last.dropped.length, 2) === "accept") return { kind: "complete", truncated: true };
        return { kind: "fallback", reason: "unverified" };
      }
    }
  };

  const run = async (): Promise<AnswerOutcome> => {
    const firstTimer = setTimeout(() => {
      if (firstAt === null && !stop.signal.aborted) {
        deadline = "first";
        stop.abort("deadline");
      }
    }, deps.timeouts.firstSentenceMs);
    const totalTimer = setTimeout(() => {
      if (!stop.signal.aborted) {
        deadline = "total";
        stop.abort("deadline");
      }
    }, deps.timeouts.totalMs);
    let polling = false;
    const stopPoll = setInterval(() => {
      if (stop.signal.aborted || polling) return;
      polling = true;
      stopRequested(deps.db, stopProbeSql(p.coachMessageId))
        .then((requested) => {
          if (requested) stopWith("beacon");
        })
        .catch(() => undefined)
        .finally(() => {
          polling = false;
        });
    }, deps.timeouts.stopPollMs ?? STOP_POLL_MS);
    let end: End;
    let model: string | null = null;
    try {
      // FIX-C: stored text (a reused chip answer, a stored explanation, the Mistake Bank's verified text) is shown
      // only when every sentence of it passes TODAY's verifier; otherwise the question gets a fresh answer.
      // FIX-C round 6 (run 4: "Analyse with the Coach" from the Mistake Bank went straight to the model): the review
      // moment's VERIFIED why first; when that moment has none (template text) the bank's verified text, which the old
      // code never looked at once the ply was a review moment.
      const reviewWhy =
        p.question.kind === "explain" && game && game.explainedPlies.includes(p.question.ply)
          ? (game.content?.moments.find((m) => m.ply === p.question.ply)?.why ?? []).filter((x) => x.v)
          : [];
      const storedSource: "review" | "bank" | null = reviewWhy.length > 0 ? "review" : p.question.kind === "explain" && game ? "bank" : null;
      const storedExplain =
        storedSource === "review"
          ? reviewWhy
          : storedSource === "bank" && game
            ? (await bankTextAt(deps.db, p.viewer.id, game.gameId, p.question.ply)).map((t) => ({ t, v: true }) as Sentence)
            : [];
      const passes = (list: readonly Sentence[]) => {
        if (list.length === 0) return false;
        const failed = list.filter((x) => x.v).map((x) => verifySentence(x.t.slice(0, COACH_SENTENCE_MAX), scope())).filter((r) => !r.ok);
        // Stored text that fails today's verifier is skipped (a fresh answer); say so, with the rules only.
        if (failed.length > 0) {
          logger.warn("coach.stored_text_skipped", {
            source: storedSource ?? "reuse",
            ply: p.question.ply,
            sentences: list.length,
            failed: failed.length,
            rules: [...new Set(failed.flatMap((r) => (r.ok ? [] : r.failures.map((f) => f.rule))))].join(","),
          });
          return false;
        }
        return true;
      };
      // A reused chip answer is keyed on the prompt (and verifier) version, so it was verified by today's rules, with
      // the tool results of its own turn (which a re-check here would not have): it is shown as stored.
      if (p.reuse) {
        writer.send("meta", { ...p.meta, replay: true });
        end = await streamStored(p.reuse.sentences, p.reuse.annotations, true);
        model = "stored";
      } else if (storedExplain.length > 0 && passes(storedExplain)) {
        writer.send("meta", { ...p.meta, model: "stored" });
        end = await streamStored(storedExplain, null, false);
        model = "stored";
      } else if (p.breaker.tripped) {
        if (p.breaker.firstTrip) {
          ctx.after(() => reportBreakerTripped({ spentMicroUsd: p.breaker.spentMicroUsd, budgetMicroUsd: p.breaker.budgetMicroUsd, distinctId: p.viewer.ref }));
        }
        writer.send("meta", { ...p.meta, model: "template" });
        writer.send("status", { phase: "thinking" });
        end = { kind: "fallback", reason: "paused" };
        model = "template";
      } else {
        writer.send("meta", p.meta);
        end = await answer();
        model = calls.length > 0 ? o.model : end.kind === "fallback" ? "template" : null;
      }
    } catch (err) {
      withSentry((Sentry) => Sentry.captureException(err, { tags: { route: "coach.ask", ...errorTags() } }));
      end = stopSource ? { kind: "aborted" } : sentences.length > 0 ? { kind: "complete", truncated: true } : { kind: "error", code: "internal" };
    } finally {
      clearTimeout(firstTimer);
      clearTimeout(totalTimer);
      clearInterval(stopPoll);
      ctx.req.signal.removeEventListener("abort", onClientAbort);
    }
    if (stopSource && end.kind !== "aborted") end = { kind: "aborted" };
    return finish(end, model);
  };

  /** Stored verified sentences (chip reuse, explain-from-stored): sent at once, no model. */
  const streamStored = async (stored: readonly Sentence[], ann: StoredAnnotations | null, replay: boolean): Promise<End> => {
    o.stored = !replay;
    o.replay = replay;
    writer.send("status", { phase: "writing" });
    for (const s of stored) {
      if (!s.v || sentences.length >= COACH_SENTENCES_MAX) continue;
      const i = sentences.length;
      const text = s.t.slice(0, COACH_SENTENCE_MAX);
      // FIX-3 S2 / FIX-C: a reused chip answer (same prompt version) keeps the checks it was verified with; stored review
      // or bank text gets the checks of today's verifier (the caller made sure every sentence of it passes).
      let checks = replay ? s.c : undefined;
      if (!checks) {
        const again = verifySentence(text, scope());
        if (!again.ok) continue;
        checks = again.checks.slice(0, 12).map((c) => ({ san: c.san.slice(0, 10), source: c.source }));
      }
      sentences.push({ t: s.t, v: true, c: checks });
      if (firstAt === null) {
        firstAt = deps.perf();
        o.firstSentenceMs = Math.round(firstAt - p.startedAt);
      }
      writer.send("sentence", { i, text, verified: true, checks });
    }
    if (ann && sentences.length > 0 && (ann.arrows.length > 0 || ann.squares.length > 0 || ann.line)) {
      writer.send("annotation", { i: sentences.length - 1, ...ann });
      mergeAnnotations(annotations, ann);
    }
    return sentences.length > 0 ? { kind: "complete", truncated: false } : { kind: "fallback", reason: "unverified" };
  };

  const finish = async (end: End, model: string | null): Promise<AnswerOutcome> => {
    const cost = answerCostOf(calls, deps.prices());
    if (cost.unknownModels.length > 0) reportCostUnknown(cost.unknownModels, "chat");
    const latencyMs = Math.round(deps.perf() - p.startedAt);
    const counted = end.kind === "complete" && !o.replay && !o.stored && calls.length > 0;
    const reason = end.kind === "fallback" ? end.reason : null;
    // FIX-C (run 1 Q4, Q9): the engine line shown must answer the question (the typed what-if's own line), or the
    // copy says plainly that the coach could not answer it.
    const fbLine = typedLine ?? p.context.engineLine;
    const gameSans = p.context.game ? replayOf(p.context.game.input).san : [];
    const related = [gameSans[p.question.ply], gameSans[p.question.ply - 1]].filter((x): x is string => typeof x === "string");
    const unrelated = typedLine === null && !p.question.whatIfUci && questionNamesOtherMove(p.question.text, fbLine, related);
    // FIX-C round 6 (run 4 Q13: "What should I study this week?" showed a move-5 line): a line that does not answer
    // the question is not shown at all; the general thread shows only the question's own what-if line.
    const shownLine = typedLine ?? (unrelated || p.question.scope === "general" ? null : p.context.engineLine);
    const fallback = reason
      ? fallbackView(reason, shownLine, reason === "engine_unavailable" && p.question.whatIfUci ? (legalUci(p.context.askedFen, p.question.whatIfUci)?.san ?? null) : null, unrelated)
      : null;
    // Round 6 (run 4 Q13: the stream stalled with no fallback frame): the fallback is final, so it goes out before the
    // database write; `done` (with `counted`) still follows the write.
    if (fallback) writer.send("fallback", fallback);
    const status: FinalRecord["status"] = end.kind === "complete" ? "COMPLETE" : end.kind === "fallback" ? "FALLBACK" : end.kind === "error" ? "FAILED" : "ABORTED";
    const kept = end.kind === "fallback" ? [] : sentences;
    o.status = end.kind === "complete" ? "complete" : end.kind === "fallback" ? "fallback" : end.kind === "error" ? "failed" : "aborted";
    o.stopSource = stopSource ?? (deadline ? "deadline" : null);
    o.verified = end.kind === "complete";
    o.truncated = end.kind === "complete" && end.truncated;
    o.counted = counted;
    o.sentences = kept.length;
    o.tokens = cost.tokens;
    o.costMicroUsd = cost.microUsd;
    o.latencyMs = latencyMs;
    o.fallbackReason = reason;
    o.model = model;
    try {
      await coachSpan("coach.persist", { status, counted }, () => persistFinal(deps.tx, {
        userId: p.viewer.id,
        coachMessageId: p.coachMessageId,
        threadId: p.threadId,
        now: ctx.now,
        status,
        sentences: kept,
        verified: end.kind === "complete",
        fallback: fallback ? { reason: fallback.reason, text: fallback.text, engineLine: fallback.engineLine } : null,
        annotations: kept.length > 0 && (annotations.arrows.length > 0 || annotations.squares.length > 0 || annotations.line) ? annotations : null,
        model,
        tokens: chargeTokens(cost.tokens),
        costMicroUsd: cost.microUsd,
        latencyMs,
        firstSentenceMs: o.firstSentenceMs,
        toolRounds: o.toolRounds,
        regenerated: o.regenerated,
        failedRules: o.failedRules,
        promptVersion: PROMPT_VERSION,
        day: p.quota.today,
        counted,
      }));
      deps.breaker.recordSpend(cost.microUsd, ctx.now);
      // §10.2: from the stop this instance saw (client abort or the beacon) to the ABORTED row persisted.
      if (status === "ABORTED" && stopAt !== null && stopSource) coachDistribution("coach.stop_latency_ms", Math.max(0, deps.perf() - stopAt), { source: stopSource });
    } catch (err) {
      withSentry((Sentry) => Sentry.captureException(err, { tags: { route: "coach.persist", ...errorTags() } }));
      // FIX-3 M1: the end transaction failed, but the model calls were made: charge them on their own (best effort;
      // the STREAMING row is swept to FAILED). A lost commit response could charge twice: the conservative side.
      if (cost.microUsd > 0 || counted) {
        try {
          await deps.tx(chatChargeSql({ userId: p.viewer.id, day: p.quota.today, now: ctx.now, counted, tokens: chargeTokens(cost.tokens), costMicroUsd: cost.microUsd }));
          deps.breaker.recordSpend(cost.microUsd, ctx.now);
        } catch (chargeErr) {
          withSentry((Sentry) => Sentry.captureException(chargeErr, { tags: { route: "coach.charge_fallback", ...errorTags() } }));
        }
      }
    }
    if (end.kind === "aborted") {
      if (stopSource === "beacon") writer.send("done", { verified: kept.length > 0, counted: false, truncated: true, stopped: true });
      writer.close();
      return o;
    }
    if (end.kind === "error") {
      writer.send("error", { code: end.code, retryable: true });
      writer.close();
      return o;
    }
    let quotaFrame = p.quota.quota;
    try {
      quotaFrame = (await loadQuota(deps.db, p.viewer, ctx.now)).quota;
    } catch {
      // The pre-stream quota is a safe stand-in (the charge is already committed).
    }
    writer.send("quota", quotaFrame);
    writer.send("done", { verified: end.kind === "complete", counted, truncated: end.kind === "complete" && end.truncated, stopped: false });
    writer.close();
    return o;
  };

  const done = run()
    .catch((err: unknown) => {
      withSentry((Sentry) => Sentry.captureException(err, { tags: { route: "coach.ask", ...errorTags() } }));
      writer.close();
      return o;
    })
    .then((out) => {
      p.endRequest({ status: out.status ?? "unknown", counted: out.counted, regenerated: out.regenerated, tool_rounds: out.toolRounds, fallback: out.fallbackReason ?? "none" });
      return out;
    });
  ctx.after(async () => {
    const outcome = await done;
    await answerTelemetry(outcome, p.question, p.quota, p.viewer);
  });
  return sseResponse(writer, prestreamMs, p.timing);
}

function sanAfter(fen: string, first: string, pv: readonly string[]): string[] {
  try {
    const chess = new Chess(fen);
    chess.move({ from: first.slice(0, 2), to: first.slice(2, 4), promotion: first[4] });
    const out: string[] = [];
    for (const m of pv) out.push(chess.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] }).san);
    return out;
  } catch {
    return [];
  }
}

/**
 * The cost of an answer's calls (§8.9; D5: recorded whatever the outcome). Each call's cost is what its provider
 * priced with the one formula (`costMicroUsd`: OpenRouter's `usage.cost`, else COACH_MODEL_PRICES, else UNKNOWN_MODEL_PRICE × tokens); a call
 * the provider could not price is priced here from the env table (`answerCost`), and stays `unknown` if that fails.
 */
export function answerCostOf(calls: readonly { usage: TokenUsage; model: string; cost: LlmFinal["cost"] }[], prices: PriceTable | null) {
  const repriced = answerCost(
    calls.filter((c) => c.cost.source === "unknown").map((c) => ({ usage: c.usage, model: c.model })),
    prices,
  );
  const known = calls.filter((c) => c.cost.source !== "unknown").reduce((n, c) => n + c.cost.microUsd, 0);
  return { microUsd: known + repriced.microUsd, tokens: answerCost(calls, null).tokens, unknownModels: repriced.unknownModels };
}

/** Server telemetry of one answer (§10.1, §10.2): PostHog events and Sentry metrics, never text. */
export async function answerTelemetry(o: AnswerOutcome, q: Question, quota: QuotaResult, viewer: Viewer): Promise<void> {
  const attrs = { kind: q.kind, tool_rounds: String(o.toolRounds), reasoning: String(o.reasoning) };
  if (o.firstSentenceMs !== null) coachDistribution("coach.first_sentence_ms", o.firstSentenceMs, attrs);
  coachDistribution("coach.answer_ms", o.latencyMs, attrs);
  coachDistribution("coach.cost_micro_usd", o.costMicroUsd, { kind: q.kind });
  if (o.tokens.promptTokens > 0) coachDistribution("coach.cache_read_ratio", o.tokens.cacheReadTokens / o.tokens.promptTokens, { kind: q.kind });
  if (o.provider) {
    reportZeroCacheRead({ provider: o.provider, promptCache: o.promptCache, historyPairs: o.historyPairs, promptTokens: o.tokens.promptTokens, cacheReadTokens: o.tokens.cacheReadTokens, model: o.model });
  }
  for (const t of o.tools) coachDistribution("coach.tool_ms", t.ms, { tool: t.tool, cached: String(t.cached) });
  for (const r of rulesOf(o.failedRules)) coachCount("coach.verify_fail", { rule: r });
  if (o.fallbackReason) coachCount("coach.fallback", { reason: o.fallbackReason });
  await captureCoachServerEvent("coach_answer_completed", completedProps(o, q, quota), viewer.ref);
  for (const f of o.failedAttempts) {
    const rules = rulesOf(f.rules);
    if (rules.length > 0) await captureCoachServerEvent("coach_verification_failed", { rules, attempt: f.attempt, kind: q.kind }, viewer.ref);
  }
  for (const t of o.tools) {
    await captureCoachServerEvent("coach_tool_called", { tool: t.tool, ms: Math.max(0, Math.round(t.ms)), cached: t.cached, ok: t.ok, source: t.source }, viewer.ref);
  }
  if (o.refusalCategory) await captureCoachServerEvent("coach_refusal", { category: o.refusalCategory, fallbackServed: o.fallbackReason === "refusal" }, viewer.ref);
}
