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
// Only sentences that pass verifySentence() are ever written to the stream (R-VER-01). Deadlines: first sentence 8 s
// (else fallback{timeout}), whole answer 45 s (truncated, or fallback{timeout} with nothing verified). A stop (the
// client went away with `supportsCancellation`, or the CO-9 beacon seen at a mid-stream update or before a tool
// round) aborts the model at once, writes nothing more (a beacon still gets `done{stopped:true}`) and stores the
// answer ABORTED: tokens and cost recorded, not counted (D5). The end is one transaction (message, thread, usage,
// spend), then the quota frame read after the charge, then `done`. Telemetry runs in after() once the stream ends.
import { drawableFromBoard } from "./drawable";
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
import { decodeMove, encodeMove, moveLabel, type Color } from "@repo/chess-analysis/codec";
import { replayOf, type CoachGameInput, type GeneralInput } from "@repo/chess-analysis/coach/facts";
import {
  buildGameCatalogue,
  buildGeneralCatalogue,
  gameContext,
  turnContext,
  nullMoveFen,
  scoreOf,
  settleBest,
  type Catalogue,
  type CatalogueWhatIf,
  type NullMoveThreat,
} from "@repo/chess-analysis/coach/claims";
import {
  ANSWER_JSON_SCHEMA,
  ANSWER_SCHEMA_NAME,
  AnswerRenderer,
  assemblyOf,
  ItemStream,
  renderAnswer,
  rerender,
  type ItemProblem,
  type RenderedSentence,
  type StoredAssembly,
} from "@repo/chess-analysis/coach/answer";
import { engineLine, engineLineMoves, type EngineLineView } from "@repo/chess-analysis/coach/engine-line";
import { answerPly, classifyQuestion, routeQuestion, type Route } from "@repo/chess-analysis/coach/route";
import { judgementName } from "@repo/chess-analysis/coach/words";
import { typedWhatIf, type TypedWhatIf } from "@repo/chess-analysis/coach/whatif";
import { verifySentence, type Check, type VerifyScope } from "@repo/chess-analysis/verify/index";
import { buildGeneralScope, buildVerifyScope, WEEK_GAMES } from "@repo/chess-analysis/coach/facts";
import type { AssistantMessage, ChatMessage, PriceTable, TokenUsage } from "@repo/contracts/internal/openrouter";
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
import { coachBurstRateLimit, refundFreeAnswer } from "./limits.server";
import { refundRateLimit } from "@/lib/rate-limit-db";
import { fallbackText } from "./copy";
import { assertCoachEnabled, gamePlyView, GENERAL_SUBJECT, generalContextSince, generalPlyView, loadCoachGame, loadRecentGames, recentGameInput, type CoachGame } from "./context.server";
import { loadCoachWeakness } from "./weakness.server";
import { whatIfNodes, workerEngine, type EngineClient, type EngineResult } from "./engine-client";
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
  reusable,
  profileDependent,
  profileReuseKey,
  leaseRenewSql,
  LEASE_RENEW_MS,
  twinStreamingSql,
  persistFinal,
  historyPairsOf,
  isStaleStream,
  retryClaimSql,
  recentAnswerTexts,
  runPrestream,
  stopProbeSql,
  stopRequested,
  type FinalRecord,
  type HistoryRow,
  type MessageKindDb,
  type StoredAnswer,
} from "./persist.server";
import { answerCost, chargeTokens, modelPrices } from "./pricing";
import { assemblePrompt, PROMPT_CANARY, PROMPT_VERSION, regenerateMessage, type CacheTtl } from "./prompt";
import { chatChargeSql, fairUseError, loadQuota, localDay, zoneOf, type QuotaResult } from "./quota.server";
import { sendCoachTrace, startCoachTrace, tracedEngine, tracedLlm } from "./langfuse.server";
import { captureCoachServerEvent, coachCount, coachDistribution, coachRequestSpan, coachSpan, coachSpanDone, reportBreakerTripped, reportCostUnknown, reportZeroCacheRead, type SpanSetter } from "./telemetry.server";
import { storedEvalOf, type ToolName, type ToolOutcome } from "./tools";
import { createSseWriter, type SseWriter } from "./sse-writer";
import { bankTextAt } from "./bank-explain.server";
import { explainKeys } from "./explain";

/** A stored sentence of this pipeline: the contract's sentence plus how it was assembled from the catalogue. */
type StoredSentence = Sentence & { a?: StoredAssembly };

/** "19.Qd2": the move label of a game ply. */
function plyLabel(input: CoachGameInput, ply: number): string {
  return `${moveLabel(ply, input.startPly)}${replayOf(input).san[ply] ?? ""}`;
}

type Db = Pick<GamesDb, "$queryRaw" | "$executeRaw">;

/** Round 9 item I: where an answer's time went (`coach.timing`), also handed to an in-process sink (the eval harness). */
export type CoachTiming = Record<string, string | number | boolean | null>;
let timingSink: ((t: CoachTiming) => void) | null = null;
/** The eval harness (scripts/coach/real-eval) reads each answer's stage timings; returns the restore function. */
export function setCoachTimingSink(fn: ((t: CoachTiming) => void) | null): () => void {
  const previous = timingSink;
  timingSink = fn;
  return () => {
    timingSink = previous;
  };
}
/** A first sentence later than this, or an answer longer than SLOW_TOTAL_MS, is logged as a warning (runtime logs). */
export const SLOW_FIRST_SENTENCE_MS = 4_000;
export const SLOW_TOTAL_MS = 15_000;

// ── Settings and dependencies ──────────────────────────────────────────────────────────────────────────────────
/** §7.4 "Deadlines" and "Tool loop". */
export type AskTimeouts = { firstSentenceMs: number; totalMs: number; toolBudgetMs: number; stopPollMs?: number; leaseRenewMs?: number };
/**
 * FIX-C round 6 (run 4: Stop showed STOPPED but the server finished and counted the answer): on Vercel a client's
 * disconnect does not reach the function, so the Stop beacon (`stopRequestedAt`) is polled this often for the whole
 * stream (it was read only every MID_STREAM_EVERY sentences: a 2-sentence answer was never stopped).
 */
export const STOP_POLL_MS = 600;
// Round 9 item I (run 8: answers at 9-19 s; L3: a regenerate reached 16.8 s): with the direct answer sent first, a
// question still without a sentence after 8 s gets the fallback (the engine's line) instead of a longer wait.
export const ASK_TIMEOUTS: AskTimeouts = { firstSentenceMs: 8_000, totalMs: 45_000, toolBudgetMs: 20_000 };
export const MAX_TOOL_ROUNDS = 3;
/** A mid-stream UPDATE … RETURNING "stopRequestedAt" every this many sentences (D19). */
export const MID_STREAM_EVERY = 3;
/** How often a re-sent question (same clientId) polls its answer while that answer streams (FIX-C round 6). */
export const SAME_CLIENT_POLL_MS = 300;
/** The retry-after of a 409 `in_flight` (one answer at a time). */
export const IN_FLIGHT_RETRY_SEC = 2;
/** Round 9 item B: a best line the answer may quote is at least this many plies when the engine has them. */
export const LINE_MIN_PLIES = 6;
/** Round 10: engine searches one question runs at once (the worker's interactive engine answers 503 when crowded). */
export const ENGINE_PARALLEL = 2;
/** Round 9 item I: no second model call once this much of the answer's time is gone (the server's answer instead). */
export const REGENERATE_BEFORE_MS = 5_000;
/** Round 9 item H: what the model may add after a direct answer of two sentences or more. */
export const MODEL_EXTRA_SENTENCES = 2;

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
  /**
   * Round 9 item I: the routed question's direct answer goes out before the model is called (default on). Tests of
   * the model's failure paths (regenerate, refusal, deadline) turn it off to reach them on a question that has one.
   */
  earlyLead?: boolean;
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
  // (Round 9: a file-level override, e.g. `earlyLead: false`, stays under a call's own overrides.)
  depsOverride = overrides ? { ...(previous ?? {}), ...overrides } : null;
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
  general: { input: GeneralInput; latest: CoachGame | null; plyView: PlyView | null; since: Date | null } | null;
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
  /** Coach round 11 (judge 12): the profile key a profile-dependent general answer is stored with (persist.server.ts). */
  profileKey?: string | null;
  retry: boolean;
  /** Round 10 (item 10): the attempt being retried was stopped after it showed a chess claim (counted): not again. */
  retryOfCounted?: boolean;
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
  // fix-r13 item 5: the week games come with the recent games (one statement, the §9.2 budget).
  const [recent, bank, weakness] = await Promise.all([loadRecentGames(db, viewer, now, 5, WEEK_GAMES), loadBankStats(db, viewer.id, now), loadCoachWeakness(db, viewer, now)]);
  const week = recent.week;
  const finished = recent.finished;
  const latest = recent.games[0] ?? null;
  const plyView = generalPlyView(latest, recent.bestThisWeek, undefined, weakness !== null);
  const input: GeneralInput = { recentGames: recent.games.map(recentGameInput), weakness, bank, finished, weekGames: week, timeZone: viewer.user.timeZone ?? null };
  return {
    scope: "general",
    game: null,
    general: { input, latest, plyView, since: generalContextSince(recent) },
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
type Recheck = (text: string, assembly?: StoredAssembly | null) => { ok: boolean; text?: string; checks: Sentence["c"] };
function recheckWith(context: Context, question: Question): Recheck {
  const scope = contextScope(context, question);
  return (text) => {
    const r = verifySentence(text, scope);
    return r.ok ? { ok: true, checks: r.checks.slice(0, 12).map((c) => ({ san: c.san.slice(0, 10), source: c.source })) } : { ok: false, checks: [] };
  };
}

/**
 * Coach catalogue: a stored answer of the current prompt version, re-sent by its own clientId, is rendered again from
 * today's catalogue by its claim keys (a sentence whose claims are gone keeps its stored text; CAT-19).
 */
function rerenderWith(context: Context, question: Question): Recheck {
  let cat: Catalogue | null = null;
  return (text, assembly) => {
    if (!assembly) return { ok: true, checks: undefined };
    cat ??= context.game
      ? buildGameCatalogue(context.game.input, { ply: question.ply, question: { kind: question.kind, text: question.text } }, { canary: PROMPT_CANARY })
      : buildGeneralCatalogue(context.general!.input, { question: { kind: question.kind, text: question.text }, askedFen: context.askedFen, userColor: context.userColor }, { canary: PROMPT_CANARY });
    const again = rerender(cat, assembly, undefined, text);
    if (!again) return { ok: true, text, checks: undefined };
    return { ok: true, text: again.text, checks: again.checks.slice(0, 12).map((c) => ({ san: c.san.slice(0, 10), source: c.source })) };
  };
}

/**
 * Round 9 follow-up 4e: the next question worth asking after a reused answer (plain words, no chess claim). Coach round
 * 11 (judge 12: "Next, you can ask how to stop it." after the thread had asked it): null when the thread already asked
 * a question of the type it suggests (`asked`: the thread's earlier questions).
 */
export function nextStepText(type: string, asked: readonly string[] = []): string | null {
  const [suggests, text] =
    type === "threat"
      ? ["defend", "Next, you can ask how to stop it."]
      : type === "trap"
        ? ["safe", "Next, you can ask where it can go safely."]
        : type === "line_explain"
          ? ["plan", "Next, you can ask for the plan here."]
          : ["line_explain", "Next, you can ask for the engine's line from here, move by move."];
  return asked.some((q) => classifyQuestion(q) === suggests) ? null : text;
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
  let profileKeyOut: string | null = null;
  /** The request's clock now (ctx.now is its start): the waits below compare leases with it. */
  const nowOf = () => new Date(ctx.now.getTime() + Math.max(0, deps.perf() - startedAt));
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
    // Coach round 11 (judge 12): a profile-dependent general question is reused only on the same local day with the
    // same profile facts (weakness, plan, bank, games).
    const gi = context.general?.input;
    const profileKey =
      gi && profileDependent({ question: question.text, chipKey: question.chipKey })
        ? profileReuseKey(localDay(ctx.now, zoneOf(viewer.user.timeZone)), {
            weakness: gi.weakness,
            bank: gi.bank,
            finished: (gi.finished ?? []).map((f) => [f.ref, f.analysed, f.endedAt ?? null]),
            games: gi.recentGames.map((g) => [g.ref, g.endedAt ?? null, g.accuracy ?? null]),
            since: context.general?.since?.toISOString() ?? null,
          })
        : null;
    profileKeyOut = profileKey;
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
          reuseSince: context.general?.since ?? null,
          profileKey,
        }),
      );
      return { quota, breaker, context, pre };
    } catch (err) {
      if (isUniqueViolation(err, "coach_messages_streaming_key")) throw inFlightError(ctx);
      throw err;
    }
  });
  if (pre.kind === "busy") {
    // Round 10 (item 11): the same question sent again within TWIN_WINDOW_SEC while its answer streams (a second POST
    // with a new clientId) waits for that answer and replays it, not counted; any other question gets the 409.
    const twin = reusable({ kind: KIND_DB[question.kind], chipKey: question.chipKey, question: question.text, whatIfUci: question.whatIfUci })
      ? (
          await deps.db.$queryRaw<{ clientId: string }[]>(
            twinStreamingSql({
              userId: viewer.id,
              now: ctx.now,
              thread: context.game ? { ref: "", kind: "GAME", subjectKey: context.game.ref, gameId: context.game.gameId } : { ref: "", kind: "GENERAL", subjectKey: GENERAL_SUBJECT, gameId: null },
              kind: KIND_DB[question.kind],
              chipKey: question.chipKey,
              ply: scope === "game" ? question.ply : null,
              whatIfUci: question.whatIfUci,
              question: question.text,
            }),
          )
        )[0]?.clientId
      : undefined;
    if (!twin) throw inFlightError(ctx);
    let answer = await answerByClientId(deps.db, viewer.id, twin, nowOf());
    const until = deps.perf() + deps.timeouts.totalMs + 5_000;
    while (answer?.status === "STREAMING" && !answer.lapsed && deps.perf() < until) {
      await new Promise((r) => setTimeout(r, SAME_CLIENT_POLL_MS));
      answer = await answerByClientId(deps.db, viewer.id, twin, nowOf());
    }
    // Coach round 11 (judge 11): the answer it waited for died (its lease lapsed): this request answers it (CO-4).
    if (answer?.status === "STREAMING" && answer.lapsed) return retryInner({ ...ctx, now: nowOf() }, answer.ref, deps, endRequest);
    if (!answer || answer.status !== "COMPLETE") throw inFlightError(ctx);
    endRequest({ status: "replay" });
    const threadRef = (await loadPriorByClientId(deps.db, viewer.id, twin))?.threadRef ?? "";
    return replayResponse(ctx, threadRef, answer, quota, question, deps, rerenderWith(context, question));
  }
  if (pre.kind === "prior") {
    // FIX-C round 6 (run 4: headers 10-17 s late; the client now re-sends the same clientId after 4 s): the same
    // question while its answer still streams waits for that answer and replays it (never a second model call).
    if (pre.answer?.status === "STREAMING") {
      const until = deps.perf() + deps.timeouts.totalMs + 5_000;
      while (pre.answer?.status === "STREAMING" && !pre.answer.lapsed && deps.perf() < until) {
        await new Promise((r) => setTimeout(r, SAME_CLIENT_POLL_MS));
        pre.answer = await answerByClientId(deps.db, viewer.id, body.clientId, nowOf());
      }
    }
    // Coach round 11 (judge 11: "Failed to fetch", then three resends each 409 after 24-50 s, the question lost after
    // ~2 min): the stream of this question died (its lease lapsed, no final write): the resend takes it over at once,
    // on the same answer row (CO-4), counted once.
    if (pre.answer?.status === "STREAMING" && pre.answer.lapsed) return retryInner({ ...ctx, now: nowOf() }, pre.answer.ref, deps, endRequest);
    if (!pre.answer || pre.answer.status === "STREAMING") throw inFlightError(ctx);
    // FIX-C (staging run 1 M4): the same question again after a Stop (or a failure) before any verified text is a
    // new attempt at it, not a replay of "stopped": it runs as CO-4 on the same answer row.
    // (Round 9 item J: Try again re-sends a stopped question's own clientId, so an ABORTED answer is asked afresh even when
    // the server's direct answer had already been shown; once that retry is COMPLETE a stale re-send replays it.)
    if (pre.answer.status === "ABORTED" || (pre.answer.status === "FAILED" && !pre.answer.sentences.some((x) => x.v))) {
      return retryInner(ctx, pre.answer.ref, deps, endRequest);
    }
    endRequest({ status: "replay" });
    // A replay of an answer stored under an older prompt (and verifier) version is re-checked sentence by sentence.
    // (A re-sent question of this prompt version is re-rendered from today's catalogue: CAT-19.)
    const recheck = pre.answer.promptVersion === PROMPT_VERSION ? rerenderWith(context, question) : recheckWith(context, question);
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
      profileKey: profileKeyOut,
      retry: false,
      startedAt,
      endRequest,
      timing: { flags: flagsAt - startedAt, reads: readsAt - flagsAt, insert: deps.perf() - readsAt },
    },
    ctx,
    deps,
  );
}

/**
 * 409 `in_flight` (one answer at a time per member). Round 9 clean-up (item 3, two tabs): the question was not taken,
 * so its `coach-burst` hit is given back: the tab that waits for another tab's answer re-sends every
 * IN_FLIGHT_RETRY_SEC until that answer ends (at most its 45 s deadline) and must never be turned into a 429 by it.
 */
function inFlightError(ctx: AskCtx): ApiError {
  ctx.after(() => refundRateLimit(coachBurstRateLimit(), { clerkUserId: ctx.viewer.clerkUserId, ip: null }));
  return new ApiError("in_flight", { retryAfterSec: IN_FLIGHT_RETRY_SEC });
}

// ── CO-4 ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** CO-4: the same pipeline on the original question, the same thread and the same coachMessageRef. */
export function handleRetry(ctx: AskCtx, ref: string, deps: AskDeps): Promise<Response> {
  return coachRequestSpan(ctx, { retry: true }, (endRequest) => retryInner(ctx, ref, deps, endRequest, { endpoint: true }));
}

async function retryInner(ctx: AskCtx, ref: string, deps: AskDeps, endRequest: SpanSetter, opts: { endpoint?: boolean } = {}): Promise<Response> {
  const startedAt = deps.perf();
  const viewer = ctx.viewer;
  const flags = await assertCoachEnabled(viewer);
  const [target, quota, breaker] = await coachSpan("coach.prestream", { retry: true }, () =>
    Promise.all([loadRetryTarget(deps.db, viewer.id, ref, ctx.now), coachSpan("coach.usage", {}, () => loadQuota(deps.db, viewer, ctx.now)), deps.breaker.state(ctx.now)]),
  );
  if (!target || !target.question) throw new ApiError("not_found");
  // A live stream → 409; a dead one (STREAMING past the staleness window: the instance died) is retried (§7.4).
  // (Coach round 11, judge 11: or one whose lease lapsed: its instance stopped renewing it.)
  if (target.status === "STREAMING" && !isStaleStream(target.createdAt, ctx.now) && !target.lapsed) throw inFlightError(ctx);
  // (Round 9 item J: an answer the member stopped is ABORTED here even when the server finished it first.)
  if (target.status === "COMPLETE") throw new ApiError("conflict", { details: { reason: "already_completed" } });
  // Round 11 (judge 13): Try again is offered only for an answer of this prompt version (threads.server.ts isRetryable);
  // the endpoint agrees with what the thread view says.
  if (opts.endpoint && target.status !== "STREAMING" && target.promptVersion !== PROMPT_VERSION) throw new ApiError("conflict", { details: { reason: "not_retryable" } });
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
    if (isUniqueViolation(err, "coach_messages_streaming_key")) throw inFlightError(ctx);
    throw err;
  }
  if (claimed === 0) throw inFlightError(ctx);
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
      retryOfCounted: target.counted,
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
  recheck: Recheck,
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
    .map((s) => ({ s, r: recheck(s.t.slice(0, COACH_SENTENCE_MAX), (s as StoredSentence).a ?? null) }))
    .filter((x) => x.r.ok);
  shown.forEach(({ s, r }, i) => writer.send("sentence", { i, text: (r.text ?? s.t).slice(0, COACH_SENTENCE_MAX), verified: true, checks: r.checks ?? s.c ?? [] }));
  if (answer.annotations && shown.length > 0 && (answer.annotations.arrows.length > 0 || answer.annotations.squares.length > 0 || answer.annotations.line)) {
    const replayed = shown.map(({ s, r }) => ({ text: (r.text ?? s.t).slice(0, COACH_SENTENCE_MAX), checks: r.checks ?? s.c ?? [] }));
    for (const f of annotationFrames(replayed, { arrows: answer.annotations.arrows, squares: answer.annotations.squares, line: answer.annotations.line })) writer.send("annotation", f);
  }
  if (answer.fallback) writer.send("fallback", { reason: answer.fallback.reason, text: answer.fallback.text, engineLine: answer.fallback.engineLine });
  if (answer.status === "FAILED" && shown.length === 0 && !answer.fallback) {
    writer.send("error", { code: "upstream_error", retryable: true });
  } else {
    writer.send("quota", quota.quota);
    writer.send("done", { verified: answer.verified, counted: false, truncated: answer.status === "ABORTED" || answer.status === "FAILED", stopped: answer.status === "ABORTED" });
  }
  // Round 11 (judge 14): a replay is free (no model call, not counted): its burst hit goes back.
  ctx.after(() => refundFreeAnswer(ctx.viewer));
  ctx.after(() =>
    captureCoachServerEvent(
      "coach_answer_completed",
      completedProps({ ...emptyOutcome(), status: "complete", verified: answer.verified, replay: true, sentences: shown.length, latencyMs: Math.round(deps.perf() - started) }, question, quota, ctx.viewer),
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

/** fix-r28: `coach_answer_completed.member_state` (free | trial | member), so the coach's cost splits by it. */
function memberStateOf(viewer: Pick<Viewer, "entitlement">): "free" | "trial" | "member" {
  if (!viewer.entitlement.entitled) return "free";
  return viewer.entitlement.trial.active ? "trial" : "member";
}

function completedProps(o: AnswerOutcome, q: Question, quota: QuotaResult, viewer?: Pick<Viewer, "entitlement">) {
  return {
    ...(viewer ? { member_state: memberStateOf(viewer) } : {}),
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
  const [, turn = "w", , , , full = "1"] = ctx.askedFen.trim().split(/\s+/);
  for (const c of checks) {
    const mv = legal.get(c.san);
    if (!mv || arrows.some((a) => a.from === mv.from && a.to === mv.to)) continue;
    // fix-r8 (A7, staging 59201199: "…resigned after 1…e5" drew e6→e5; 11…d5 drawn d4→d5, 27…Bg5 e3→g5, 62.Kf5 from
    // the king's square before the line): the board is static, so only a move playable from the position on it is
    // drawn: the first move of a line (never a later one, whose piece is not on its from-square yet), and, when the
    // sentence numbers it, only when that number is the asked position's own next move.
    if (!drawableFromBoard(text, c.san, { n: Number(full), black: turn === "b" })) continue;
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

/** The move numbers a sentence gives `san` ("1…e5" → {n: 1, black: true}); empty when it is named bare. */
export function moveLabelsOf(text: string, san: string): { n: number; black: boolean }[] {
  const bare = san.replace(/[+#]+$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(\\d+)(\\.\\.\\.|…|\\.)\\s?${bare}(?![a-zA-Z0-9=])`, "g");
  return [...text.matchAll(re)].map((m) => ({ n: Number(m[1]), black: m[2] !== "." }));
}

/** The square a SAN move goes to ("Nxd4" → "d4", "e8=Q+" → "e8"); castling → its file pair; null when unreadable. */
function sanTargets(san: string): string[] {
  const s = san.replace(/[+#!?]+$/, "");
  if (/^O-O-O$/.test(s)) return ["c1", "c8"];
  if (/^O-O$/.test(s)) return ["g1", "g8"];
  const m = /([a-h][1-8])(?:=[QRBN])?$/.exec(s);
  return m ? [m[1]!] : [];
}

/**
 * fix-r8 (A7, staging 59201199: in a replayed answer the arrow of sentence 1 was drawn with sentence 4): a stored answer
 * keeps one merged annotation; on replay it goes back to the sentences that named it. An arrow belongs to the first
 * sentence one of whose checked moves lands on its square, a square to the first sentence that says "on <square>", the
 * line to the sentence with the engine's (pv-1) arrow; whatever no sentence claims stays on the last one, as before.
 */
export function annotationFrames(
  shown: readonly { text: string; checks: readonly { san: string }[] }[],
  ann: Omit<CoachStreamFrame<"annotation">, "i">,
): CoachStreamFrame<"annotation">[] {
  if (shown.length === 0) return [];
  const frames = shown.map(() => ({ arrows: [] as CoachStreamFrame<"annotation">["arrows"], squares: [] as string[], line: null as CoachStreamFrame<"annotation">["line"] }));
  const last = shown.length - 1;
  for (const a of ann.arrows) {
    const j = shown.findIndex((x) => x.checks.some((c) => sanTargets(c.san).includes(a.to)));
    frames[j < 0 ? last : j]!.arrows.push(a);
  }
  for (const sq of ann.squares) {
    const j = shown.findIndex((x) => new RegExp(`\\bon ${sq}\\b`).test(x.text));
    frames[j < 0 ? last : j]!.squares.push(sq);
  }
  if (ann.line) {
    const j = frames.findIndex((f) => f.arrows.some((a) => a.tone === "pv-1"));
    frames[j < 0 ? last : j]!.line = ann.line;
  }
  return frames.flatMap((f, i) => (f.arrows.length > 0 || f.squares.length > 0 || f.line ? [{ i, ...f }] : []));
}

function mergeAnnotations(acc: { arrows: CoachStreamFrame<"annotation">["arrows"]; squares: string[]; line: CoachStreamFrame<"annotation">["line"] }, a: Omit<CoachStreamFrame<"annotation">, "i">) {
  for (const arrow of a.arrows) if (acc.arrows.length < 4 && !acc.arrows.some((x) => x.from === arrow.from && x.to === arrow.to)) acc.arrows.push(arrow);
  for (const sq of a.squares) if (acc.squares.length < 6 && !acc.squares.includes(sq)) acc.squares.push(sq);
  acc.line ??= a.line;
}

type AttemptOutcome =
  | { kind: "ok"; problems: ItemProblem[]; message: AssistantMessage | null }
  | { kind: "limit" }
  | { kind: "refusal"; category: string | null }
  | { kind: "max_tokens"; problems: ItemProblem[] }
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
  // Langfuse (langfuse.server.ts): null unless the keys are set. Recorded in memory here, sent in after().
  const trace = startCoachTrace({
    name: "coach-chat",
    tags: ["coach-chat", `scope-${p.question.scope}`, ...(p.retry ? ["retry"] : [])],
    sessionId: p.meta.threadRef,
    userId: p.viewer.ref,
    rootType: "agent",
    input: { question: p.question.text, kind: p.question.kind, scope: p.question.scope, ply: p.question.ply, ...(p.question.chipKey ? { chip: p.question.chipKey } : {}), ...(p.question.whatIfUci ? { whatIf: p.question.whatIfUci } : {}) },
    metadata: { request_id: ctx.requestId.slice(0, 64), coach_message_ref: p.meta.coachMessageRef, prompt_version: PROMPT_VERSION, retry: p.retry },
  });
  const sentences: StoredSentence[] = [];
  const annotations = { arrows: [] as CoachStreamFrame<"annotation">["arrows"], squares: [] as string[], line: null as CoachStreamFrame<"annotation">["line"] };
  /** Every model call of the answer (the answer, the regenerate), each with the cost its provider priced. */
  const calls: { usage: TokenUsage; model: string; cost: LlmFinal["cost"] }[] = [];
  let firstAt: number | null = null;
  /** The what-if of this turn as the catalogue reads it (the chip's, or one typed in the question). */
  let catWhatIf: CatalogueWhatIf | null = null;
  /** The engine line of a typed what-if (the fallback shows it: it answers the question). */
  let typedLine: EngineLineView | null = null;

  const game = p.context.game;
  /** The game's input; round 9 (run 8 #23, #37): a best line shorter than LINE_MIN_PLIES is extended by the engine. */
  let input: CoachGameInput | null = game?.input ?? null;
  const n = input ? replayOf(input).san.length : 0;
  /** Round 9 item I: where the time goes, per stage (logged once per answer as `coach.timing`). */
  const stages = { engine: 0, threatEngine: 0, catalogue: 0, catalogueBuilds: 0, leadAt: null as number | null, llmFirstToken: null as number | null, modelSentenceAt: null as number | null, llm: 0, regenerated: false };
  const playedSan = input && p.question.ply < n ? (replayOf(input).san[p.question.ply] as string) : null;
  const bestUci = input ? decodeMove(input.best[p.question.ply] ?? 0) : null;
  const bestSan = bestUci ? (legalUci(p.context.askedFen, bestUci)?.san ?? null) : (p.context.engineLine?.san[0] ?? null);
  const playedJudgement = input ? judgementName(input.judgements[p.question.ply] ?? 0) : null;
  const playedBad = playedJudgement !== null && ["BLUNDER", "MISTAKE", "MISS", "INACCURACY"].includes(playedJudgement);

  /**
   * Round 8 (run 6 #24a): a typed or chip question that names a move elsewhere in the game is answered at that move's
   * position (the answer says which); what-ifs and explanations stay at the board's ply.
   */
  const aPly =
    input && (p.question.kind === "typed" || p.question.kind === "chip") && !p.question.whatIfUci
      ? answerPly(replayOf(input).san, input.startPly, p.question.text, p.question.ply)
      : p.question.ply;
  /** The catalogue of this turn (rebuilt when the what-if changes it). */
  let cat: Catalogue | null = null;
  /** Round 9 item H: how many sentences this answer may have (fewer once the server's direct answer was said). */
  let sentenceCap = COACH_SENTENCES_MAX;
  /** Round 9 item E: the null-move search's threat (the side not to move moves twice), when the engine found one. */
  let nullThreat: NullMoveThreat | null = null;
  /** Round 10 (item 7): "how do I deal with it": the engine's search of the obvious capture, when there is one. */
  let defendCapture: { uci: string; pv: readonly string[]; eval: number } | null = null;
  const catalogue = (): Catalogue => {
    if (cat) return cat;
    const started = deps.perf();
    const question = { kind: p.question.kind, text: p.question.text };
    cat = input
      ? buildGameCatalogue(input, { ply: aPly, question, whatIf: catWhatIf, boardPly: p.question.ply, nullThreat, defendCapture }, { canary: PROMPT_CANARY })
      : buildGeneralCatalogue(p.context.general!.input, { question, askedFen: p.context.askedFen, userColor: p.context.userColor, whatIf: catWhatIf, now: ctx.now }, { canary: PROMPT_CANARY });
    stages.catalogue += deps.perf() - started;
    stages.catalogueBuilds += 1;
    return cat;
  };

  /**
   * Round 9 item B (run 8 #23, #37: "the engine's line" was one move): the analysis stores a principal variation only
   * at flagged plies, so elsewhere the best line was the stored best move alone. A line the answer may quote that is
   * shorter than LINE_MIN_PLIES is asked of the engine: the stored best move first (the grades and evals stay the
   * stored ones), then the engine's line after it. Item E: a threat question also gets a null-move search. Both run
   * at once, before the catalogue is built.
   */
  const prepareEngine = async (): Promise<void> => {
    const g = input;
    if (!g || p.question.whatIfUci || p.question.kind === "explain") return;
    const type = classifyQuestion(p.question.text, { chipKey: p.question.chipKey });
    const r = replayOf(g);
    const plies = new Set<number>();
    // (Every question about the position may quote its best line: only the game-level ones never do.)
    if (!["opening", "summary", "decisive", "help", "offtopic", "injection", "weakness", "study", "week_best"].includes(type)) plies.add(aPly);
    if (["why_move", "alternative", "why_bad"].includes(type) && aPly > 0) plies.add(aPly - 1);
    // Round 10 (live run r10a: 503 "busy" from the worker's interactive engine when three or four searches arrived at
    // once): the searches are tasks run at most ENGINE_PARALLEL at a time, the threat search first.
    const tasks: (() => Promise<void>)[] = [];
    const extended: Record<string, { pv: string; alts: readonly string[]; d: number; e?: number }> = {};
    /** Round 11: the engine's fresh first choice for a plan, when it replaced the stored best move. */
    let planBest: readonly number[] | null = null;
    // Round 10 (item 5, run 9 #8: "15.Nxe6 …, about +4.0", the eval of the analysis' shallower search, while a what-if
    // of 15.Nxe6 then said +2.8): a question whose answer is the position's line searches that line now (the stored best
    // move first), and the line carries the eval of THAT search; a plan asks the engine's own first choice instead.
    const lineFirst = ["plan", "line_explain", "why_move"].includes(type);
    const sign = g.userColor === "w" ? 1 : -1;
    const forcedLine = (ply: number, research: boolean) => async (): Promise<void> => {
      const stored = g.lines?.[String(ply)];
      const have = stored?.pv ? stored.pv.split(" ").filter(Boolean).length : 0;
      const best = decodeMove(g.best[ply] ?? 0);
      const fen = r.fens[ply];
      if (!best || !fen) return;
      const started = deps.perf();
      const res = await engine({ v: 1, fen, moves: [best], multipv: 1, nodes: whatIfNodes(), reqId: `line-${ply}-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal });
      stages.engine = Math.max(stages.engine, deps.perf() - started);
      if (!res.ok) return;
      const tail = res.result.lines[0]?.pvUci ?? [];
      const ev = res.result.lines[0] ? storedEvalOf(res.result.lines[0]) : null;
      // (A fresh line shorter than the stored one keeps the stored one, with the stored eval.)
      if (tail.length + 1 <= have && !(research && tail.length + 1 >= LINE_MIN_PLIES)) return;
      // (Within 0.3 pawns of the stored eval the line keeps the stored number: one answer never shows two numbers for the
      // same position that differ only by search noise.)
      const se = g.evals[ply];
      const own = ev !== null && !(se !== undefined && Math.abs(ev - se) <= 30);
      extended[String(ply)] = { pv: [best, ...tail].join(" "), alts: stored?.alts ?? [], d: stored?.d ?? 0, ...(own ? { e: ev as number } : {}) };
    };
    for (const ply of plies) {
      const stored = g.lines?.[String(ply)];
      const have = stored?.pv ? stored.pv.split(" ").filter(Boolean).length : 0;
      const best = decodeMove(g.best[ply] ?? 0);
      const fen = r.fens[ply];
      const research = lineFirst && ply === aPly;
      if ((have >= LINE_MIN_PLIES && !research) || !best || !fen) continue;
      if (type === "plan" && ply === aPly) {
        // One search: the engine's own first choice. Its line is the plan's when it starts with the stored best move
        // (that line's own eval) or rates the position 0.3 better for the member; else the stored best's line is
        // searched as for any other question.
        tasks.push(async () => {
          const res = await engine({ v: 1, fen, multipv: 1, nodes: whatIfNodes(), reqId: `first-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal });
          const l = res.ok ? res.result.lines[0] : undefined;
          const ev = l ? storedEvalOf(l) : null;
          const se = g.evals[ply] ?? null;
          // (Round 11, finding 1: the engine's own fresh choice is followed when it differs from the stored best move; a
          // short principal variation (a cached search) is extended by a search after its first move.)
          if (l && ev !== null && l.pvUci.length < LINE_MIN_PLIES && l.pvUci[0] && l.pvUci[0] !== best && !stop.signal.aborted) {
            const res2 = await engine({ v: 1, fen, moves: [l.pvUci[0]], multipv: 1, nodes: whatIfNodes(), reqId: `first2-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal });
            const tail = res2.ok ? (res2.result.lines[0]?.pvUci ?? []) : [];
            if (tail.length + 1 > l.pvUci.length) {
              extended[String(ply)] = { pv: [l.pvUci[0], ...tail].slice(0, 12).join(" "), alts: [], d: res2.ok ? res2.result.depth : 0, e: ev };
              const nb = [...g.best];
              nb[ply] = encodeMove(l.pvUci[0]);
              planBest = nb;
              return;
            }
          }
          if (l && ev !== null && l.pvUci.length >= LINE_MIN_PLIES) {
            const own = !(se !== null && Math.abs(ev - se) <= 30) || l.pvUci[0] !== best;
            extended[String(ply)] = { pv: l.pvUci.join(" "), alts: stored?.alts ?? [], d: stored?.d ?? 0, ...(own ? { e: ev } : {}) };
            return;
          }
          if (!stop.signal.aborted) await forcedLine(ply, true)();
        });
        continue;
      }
      tasks.push(forcedLine(ply, research));
    }
    // Round 11 (judge run 10, finding 1: "From here the engine's line is 15.Nxe6 …" from a stale stored best move while
    // the engine's own choice there was 15.Ne4): every question about the position also asks the engine for its own
    // first choice here (unforced). When it disagrees with the stored best move, the fresher search is followed unless
    // the stored move's own search at this budget rates it at least as well; the catalogue then never calls the other
    // move the engine's choice (claims.ts `settleBest` adds the check against the move played).
    let fresh: { pv: string[]; e: number; depth: number } | null = null;
    if (plies.has(aPly) && type !== "plan" && r.fens[aPly] && aPly < r.san.length + 1) {
      const fen = r.fens[aPly] as string;
      tasks.push(async () => {
        const res = await engine({ v: 1, fen, multipv: 1, nodes: whatIfNodes(), reqId: `fresh-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal });
        const l = res.ok ? res.result.lines[0] : undefined;
        const ev = l ? storedEvalOf(l) : null;
        if (res.ok && l && ev !== null) fresh = { pv: [...l.pvUci], e: ev, depth: res.result.depth };
      });
    }
    if (type === "threat" || type === "defend" || type === "plan" || type === "undefended") {
      const fen = r.fens[aPly];
      const flipped = fen ? nullMoveFen(fen) : null;
      if (flipped) {
        tasks.unshift(async () => {
          const started = deps.perf();
          const res = await engine({ v: 1, fen: flipped, multipv: 1, nodes: whatIfNodes(), reqId: `null-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal });
          stages.threatEngine = deps.perf() - started;
          const line = res.ok ? res.result.lines[0] : undefined;
          const ev = line ? storedEvalOf(line) : null;
          if (line && ev !== null) nullThreat = { fen: flipped, pv: line.pvUci, eval: ev };
        });
      }
    }
    // Round 10 (item 7, run 9 #25: "why not 31.Kxh3?"): for "how do I deal with it", the member's most valuable capture
    // that is not the engine's move is searched too (last), so the answer can say what it allows.
    if (type === "defend") {
      const fen = r.fens[aPly];
      const bestU = decodeMove(g.best[aPly] ?? 0);
      if (fen) {
        const caps = new Chess(fen).moves({ verbose: true }).filter((m) => m.captured && `${m.from}${m.to}${m.promotion ?? ""}` !== bestU);
        const VAL: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };
        caps.sort((a, b) => (VAL[b.captured ?? "p"] ?? 0) - (VAL[a.captured ?? "p"] ?? 0));
        const cap = caps[0];
        if (cap && (VAL[cap.captured ?? "p"] ?? 0) >= 3) {
          const cu = `${cap.from}${cap.to}${cap.promotion ?? ""}`;
          tasks.push(async () => {
            const res = await engine({ v: 1, fen, moves: [cu], multipv: 1, nodes: whatIfNodes(), reqId: `cap-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal });
            const l = res.ok ? res.result.lines[0] : undefined;
            const ev = l ? storedEvalOf(l) : null;
            if (l && ev !== null) defendCapture = { uci: cu, pv: [...l.pvUci], eval: ev };
          });
        }
      }
    }
    if (tasks.length === 0) return;
    const queue = [...tasks];
    await Promise.all(
      Array.from({ length: Math.min(ENGINE_PARALLEL, queue.length) }, async () => {
        for (let t = queue.shift(); t; t = queue.shift()) {
          if (stop.signal.aborted) return;
          await t();
        }
      }),
    );
    let best = (planBest as readonly number[] | null) ?? g.best;
    const fr = fresh as { pv: string[]; e: number; depth: number } | null;
    const storedBest = decodeMove(g.best[aPly] ?? 0);
    if (fr && fr.pv.length > 0 && storedBest && fr.pv[0] !== storedBest) {
      const forced = extended[String(aPly)];
      const storedLine = g.lines?.[String(aPly)];
      // The stored move's own eval at this budget (its forced search), else the stored analysis' when that searched deeper.
      const theirs = forced?.pv.split(" ")[0] === storedBest ? (forced.e ?? g.evals[aPly] ?? null) : storedLine && storedLine.d > fr.depth ? (g.evals[aPly] ?? null) : null;
      if (theirs === null || sign * (scoreOf(fr.e) - scoreOf(theirs)) > 0) {
        const nb = [...g.best];
        nb[aPly] = encodeMove(fr.pv[0] as string);
        best = nb;
        extended[String(aPly)] = { pv: fr.pv.slice(0, 12).join(" "), alts: [], d: fr.depth, e: fr.e };
      }
    } else if (fr && fr.pv.length >= LINE_MIN_PLIES && storedBest && fr.pv[0] === storedBest) {
      const have = (extended[String(aPly)]?.pv ?? g.lines?.[String(aPly)]?.pv ?? "").split(" ").filter(Boolean).length;
      if (fr.pv.length > have) {
        const se = g.evals[aPly];
        const own = !(se !== undefined && Math.abs(fr.e - se) <= 30);
        extended[String(aPly)] = { pv: fr.pv.slice(0, 12).join(" "), alts: g.lines?.[String(aPly)]?.alts ?? [], d: fr.depth, ...(own ? { e: fr.e } : {}) };
      }
    }
    // Round 11 (scorer r11a #23: "move by move" got a two-ply line; a cached search can return a short principal
    // variation): a line still shorter than LINE_MIN_PLIES for a line, plan or why question is extended by one more
    // search after its last move.
    // (The catalogue's own check against the move played (claims.ts `settleBest`) is applied here first, so the line it
    // settles on is the one extended: run r11b's "15.Ne4 Qb8" was the move played plus one stored reply.)
    {
      const k = String(aPly);
      const settled = settleBest({ ...g, best, lines: { ...(g.lines ?? {}), ...extended } }, aPly);
      if (settled.best[aPly] !== best[aPly] && settled.lines?.[k]) {
        best = settled.best;
        extended[k] = settled.lines[k]!;
      }
    }
    if (["line_explain", "plan", "why_move", "best"].includes(type) && !stop.signal.aborted) {
      const k = String(aPly);
      const cur = (extended[k]?.pv ?? g.lines?.[k]?.pv ?? (decodeMove(best[aPly] ?? 0) ?? "")).split(" ").filter(Boolean);
      const fen = r.fens[aPly];
      if (fen && cur.length >= 1 && cur.length < LINE_MIN_PLIES) {
        const res = await engine({ v: 1, fen, moves: cur.slice(0, 11), multipv: 1, nodes: whatIfNodes(), reqId: `ext-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal });
        const tail = res.ok ? (res.result.lines[0]?.pvUci ?? []) : [];
        if (tail.length > 0) extended[k] = { ...(extended[k] ?? { alts: g.lines?.[k]?.alts ?? [], d: g.lines?.[k]?.d ?? 0, ...(g.lines?.[k]?.e !== undefined ? { e: g.lines[k]!.e } : {}) }), pv: [...cur, ...tail].slice(0, 12).join(" ") };
      }
    }
    if (Object.keys(extended).length > 0 || best !== g.best) input = { ...g, best, lines: { ...(g.lines ?? {}), ...extended } };
    cat = null;
  };
  /** The verifier scope stored text is re-checked in (the catalogue's: the same facts the claims were built from). */
  const scope = (): VerifyScope => catalogue().verifyScope;
  /** Round 8 item 4: stored explain text (review or bank) is checked in the plain verify scope: it holds the same
   *  facts, without building every claim of the catalogue first (≈ 10× cheaper), so the text is on screen at once. */
  let ls: VerifyScope | null = null;
  const storedScope = (): VerifyScope => (ls ??= cat ? cat.verifyScope : contextScope(p.context, p.question));

  /**
   * Round 7: the question's type and the claims that answer it (route.ts), on this turn's catalogue. The renderer says
   * the first before the model's first item and any other the model left out at the end; a follow-up resolves against
   * the keys the thread's last answer showed.
   */
  let routed: { cat: Catalogue; route: Route } | null = null;
  /** Round 8: the claim keys of the thread's last two answers (a claim they said is referenced, not restated). */
  const recentKeys = (): string[] => historyPairsOf(p.history, PROMPT_VERSION).slice(-2).flatMap((x) => x.keys);
  const route = (): Route => {
    const c = catalogue();
    if (routed && routed.cat === c) return routed.route;
    const prior = historyPairsOf(p.history, PROMPT_VERSION);
    const r = routeQuestion(c.claims, {
      text: p.question.text,
      chipKey: p.question.chipKey,
      whatIf: catWhatIf !== null && catWhatIf !== undefined,
      ply: aPly,
      previousKeys: prior[prior.length - 1]?.keys ?? [],
    });
    routed = { cat: c, route: r };
    return r;
  };

  const emitSentence = (text: string, checks: readonly Check[], assembly: StoredAssembly | null = null, noBoard = false): void => {
    const i = sentences.length;
    const c = checks.slice(0, 12).map((x) => ({ san: x.san.slice(0, 10), source: x.source }));
    // FIX-3 S2: the checked moves travel with the stored sentence; the catalogue's assembly lets a replay re-render it.
    sentences.push({ t: text, v: true, c, ...(assembly ? { a: assembly } : {}) });
    if (firstAt === null) {
      firstAt = deps.perf();
      o.firstSentenceMs = Math.round(firstAt - p.startedAt);
    }
    writer.send("sentence", { i, text, verified: true, checks: c });
    const ann = noBoard ? null : sentenceAnnotation(text, checks, { askedFen: p.context.askedFen, bestSan, playedSan, playedBad, line: p.context.engineLine });
    if (ann) {
      writer.send("annotation", { i, ...ann });
      mergeAnnotations(annotations, ann);
    }
  };
  const emitRendered = (s: RenderedSentence) => emitSentence(s.text.slice(0, COACH_SENTENCE_MAX), s.checks, assemblyOf(s), s.keys.includes("whatif.no_engine"));

  /** §10.2 "Errors": captures carry the served (else requested) model and the attempt. */
  const errorTags = (): Record<string, string> => ({ model: (o.model ?? o.requestedModel ?? "none").slice(0, 100), attempt: o.regenerated ? "2" : "1" });

  /** Every MID_STREAM_EVERY sentences: the progress row, and the beacon. */
  const midStream = async (): Promise<void> => {
    if (sentences.length === 0 || sentences.length % MID_STREAM_EVERY !== 0 || stop.signal.aborted) return;
    try {
      if (await stopRequested(deps.db, midStreamSql(p.coachMessageId, sentences, ctx.now), ctx.now)) stopWith("beacon");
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
    ...(input && playedSan ? { grounded: { askedMove: plyLabel(input, p.question.ply), ...(playedJudgement ? { label: playedJudgement } : {}), ...(bestSan ? { bestMove: bestSan } : {}) } } : {}),
    ...(p.faults.unverifiedAt !== undefined ? { unverifiedAt: p.faults.unverifiedAt } : {}),
    // The mock answers from the catalogue (the OpenRouter provider never sends hints).
    claims: catalogue().claims.map((c) => ({ id: c.id, kind: c.kind, key: c.key, text: c.text })),
  });

  const engine: EngineClient = tracedEngine(p.faults.engineDown ? async () => ({ ok: false, reason: "unavailable", ms: 0 }) : deps.engine, trace);

  /** One model call: the JSON items, rendered and shown sentence by sentence as each settles. */
  const recentText = recentAnswerTexts(p.history);
  const newRenderer = () => new AnswerRenderer(catalogue(), { maxSentences: COACH_SENTENCES_MAX, required: route().required, core: route().core, avoid: route().avoid, recent: recentKeys(), recentText });
  const draft = async (llm: LlmProvider, attempt: 1 | 2, messages: ChatMessage[], pre: AnswerRenderer | null = null): Promise<AttemptOutcome> => {
    // The required claims only on the first attempt (a second one runs only when the first showed nothing).
    // (The second attempt runs only when the first showed nothing: the direct answer is still owed.)
    // Round 9 item I: the first attempt's renderer has already said the server's direct answer (`pre`).
    const renderer = pre ?? newRenderer();
    const reader = new ItemStream();
    const attemptCtl = new AbortController();
    const signal = AbortSignal.any([stop.signal, attemptCtl.signal]);
    let limit = false;
    let capped = false;
    let wrote = false;
    const verifyStarted = Date.now();
    const show = async (list: RenderedSentence[]): Promise<boolean> => {
      for (const s of list) {
        if (sentences.length >= sentenceCap) {
          // (The direct answer's cap is the answer being complete, not cut: the model is stopped, nothing is truncated.)
          if (sentenceCap < COACH_SENTENCES_MAX) capped = true;
          else limit = true;
          return false;
        }
        emitRendered(s);
        await midStream();
        // (Round 7: the server's direct answer comes as several sentences at once; a turn of the event loop between
        // them lets a client that went away, or a Stop, end the answer between two sentences.)
        if (list.length > 1) await new Promise<void>((resolve) => setImmediate(resolve));
        if (stop.signal.aborted) return false;
      }
      return true;
    };
    const streamed = await coachSpan("llm.stream", { attempt, round: 0, purpose: "chat" }, async (set): Promise<{ final: LlmFinal | null; error: unknown }> => {
      const stream = llm.stream({
        purpose: "chat",
        messages,
        responseFormat: { name: ANSWER_SCHEMA_NAME, schema: ANSWER_JSON_SCHEMA, strict: true },
        // FIX-C D: the effort (COACH_EFFORT) is always sent; the flag keeps reasoning_details across turns.
        reasoningContinuity: o.reasoning,
        signal,
        hints: llmHints(attempt),
      });
      let out: LlmFinal | null = null;
      let error: unknown = null;
      try {
        outer: for await (const ev of stream) {
          if (ev.type !== "text") continue;
          stages.llmFirstToken ??= deps.perf() - p.startedAt;
          if (!wrote && sentences.length === 0) {
            wrote = true;
            writer.send("status", { phase: "writing" });
          }
          for (const raw of reader.push(ev.delta)) {
            const settled = renderer.push(raw);
            if (settled.length > 0) stages.modelSentenceAt ??= deps.perf() - p.startedAt;
            if (!(await show(settled))) {
              attemptCtl.abort(limit ? "limit" : capped ? "cap" : "stop");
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
        aborted_by: stopSource ?? deadline ?? (attemptCtl.signal.aborted ? "limit" : "none"),
      });
      return { final: out, error };
    });
    // The open sentence (complete items only: a cut item never parsed) unless the member stopped; a model that finished
    // normally adding nothing gets the server's direct answer.
    if (!stop.signal.aborted && !limit && streamed.error === null && streamed.final?.stop === "end_turn") await show(renderer.finishedQuietly());
    if (!stop.signal.aborted && !limit) await show(renderer.flush());
    if (renderer.problems.length > 0) {
      const counts: Record<string, number> = {};
      for (const pr of renderer.problems) counts[pr.kind] = (counts[pr.kind] ?? 0) + 1;
      logger.info("coach.answer_items", { attempt, accepted: renderer.accepted.length, shown: renderer.sentences, ...counts });
      if (counts.backstop) reportSentry("coach.catalogue_backstop", "warning", { attempt: String(attempt) });
    }
    // (The composer's own choices, a repeat dropped or a connective it would not use, are not failures.)
    const failed = renderer.problems.filter((x) => x.kind !== "repeat" && x.kind !== "composer");
    coachSpanDone("coach.verify", { attempt, sentences: renderer.sentences, failed_rules: failed.map((x) => x.kind).join(",").slice(0, 200) }, verifyStarted, Date.now());
    trace?.meta({ [`verify_${attempt}`]: { shown: renderer.sentences, accepted: renderer.accepted.length, failed_rules: failed.map((x) => x.kind).join(",").slice(0, 150) } });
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
    if (limit) return { kind: "limit" };
    if (capped && !stop.signal.aborted) return { kind: "ok", problems: renderer.problems, message: null };
    if (stop.signal.aborted || final?.stop === "aborted" || !final) return { kind: "aborted" };
    if (final.stop === "refusal") return { kind: "refusal", category: final.refusalCategory };
    if (final.stop === "max_tokens") return { kind: "max_tokens", problems: renderer.problems };
    if (!reader.started()) renderer.problems.push({ index: 0, kind: "unreadable", detail: "no items array" });
    return { kind: "ok", problems: renderer.problems, message: final.message };
  };

  /** The answer: what-if pre-run, the code answers, two model calls at most. Resolves with the terminal kind. */
  type End =
    | { kind: "complete"; truncated: boolean; nonAnswer?: boolean }
    | { kind: "fallback"; reason: FallbackReason }
    | { kind: "error"; code: "upstream_error" | "upstream_timeout" | "internal" }
    | { kind: "aborted" };

  /** The model was cut off: by a stop (the member) or by a deadline (8 s to the first sentence, 45 s in all). */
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

  /** A code answer: the named claims of the catalogue, rendered and shown (no model call, not counted). */
  const codeAnswer = (keys: readonly string[], nonAnswer = false): End => {
    writer.send("status", { phase: "writing" });
    const c = catalogue();
    const items = keys.map((k) => c.claims.find((x) => x.key === k)).filter((x): x is NonNullable<typeof x> => !!x).map((x) => ({ claim: x.id }));
    for (const s of renderAnswer(c, items, { maxSentences: COACH_SENTENCES_MAX, required: route().required }).sentences) emitRendered(s);
    // Round 7 (dev browser pass): "The engine is unavailable right now …" is not an answer: the turn is not marked
    // verified (no badge) and that sentence draws nothing on the board.
    return sentences.length > 0 ? { kind: "complete", truncated: false, ...(nonAnswer ? { nonAnswer: true } : {}) } : { kind: "fallback", reason: "unverified" };
  };

  /**
   * Round 9 clean-up (item 6, #13): a what-if is searched twice in parallel with the same node budget, the position the
   * move is played in and the move itself, so both sides of "Here …; after M you would be …" come from the same search
   * settings in this request (never the stored analysis against the interactive search).
   */
  const whatIfSearches = (fen: string, uci: string): Promise<[EngineResult, EngineResult]> =>
    Promise.all([
      engine({ v: 1, fen, moves: [uci], multipv: 1, nodes: whatIfNodes(), reqId: `whatif-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal }),
      engine({ v: 1, fen, multipv: 1, nodes: whatIfNodes(), reqId: `whatif-base-${ctx.requestId}`.slice(0, 64) }, { signal: stop.signal }),
    ]);
  const baseOf = (r: EngineResult): { baseEval: number | null; basePv: string[] | null } =>
    r.ok ? { baseEval: storedEval(r), basePv: r.result.lines[0]?.pvUci ?? null } : { baseEval: null, basePv: null };

  const answer = async (): Promise<End> => {
    if (p.question.whatIfUci) {
      const san = legalUci(p.context.askedFen, p.question.whatIfUci)?.san ?? p.question.whatIfUci;
      writer.send("status", { phase: "engine", label: `Checking ${san} with the engine`.slice(0, 80) });
      const [res, base] = await whatIfSearches(p.context.askedFen, p.question.whatIfUci);
      o.tools.push({ tool: "play_moves", ms: res.ms, cached: res.ok && res.result.cached, ok: res.ok, source: "worker" });
      if (!res.ok) {
        if (stop.signal.aborted) return endFromStop();
        return { kind: "fallback", reason: "engine_unavailable" };
      }
      catWhatIf = { kind: "legal", fen: p.context.askedFen, uci: p.question.whatIfUci, anchor: null, replyPv: res.result.lines[0]?.pvUci ?? [], eval: storedEval(res), ...baseOf(base) };
      cat = null;
    } else {
      // FIX-C (staging Q6, Q4): a what-if typed in the question is read by code. An illegal move gets the reason from
      // chess.js, with no model call; a legal one gets the engine's line before the model sees the claims.
      const typed: TypedWhatIf = p.question.kind === "typed" || p.question.kind === "chip" ? typedWhatIf(p.question.text, contextScope(p.context, p.question)) : { kind: "none" };
      if (typed.kind === "illegal") {
        catWhatIf = { kind: "illegal", san: typed.san, text: typed.text };
        cat = null;
        return codeAnswer(["whatif.illegal"]);
      }
      if (typed.kind === "legal") {
        writer.send("status", { phase: "engine", label: `Checking ${typed.san} with the engine`.slice(0, 80) });
        const [res, base] = await whatIfSearches(typed.fen, typed.uci);
        o.tools.push({ tool: "play_moves", ms: res.ms, cached: res.ok && res.result.cached, ok: res.ok, source: "worker" });
        if (res.ok) {
          const replyPv = res.result.lines[0]?.pvUci ?? [];
          const ev = storedEval(res);
          catWhatIf = { kind: "legal", fen: typed.fen, uci: typed.uci, anchor: typed.anchor, replyPv, eval: ev, ...baseOf(base) };
          const line = engineLine(typed.fen, [typed.uci, ...replyPv], ev ?? 0);
          if (line) typedLine = line;
          cat = null;
        } else if (stop.signal.aborted) return endFromStop();
        else {
          // FIX-C round 6: the engine is unavailable. Said plainly, by code (no model call, not counted), with what the
          // board itself shows about the move: what it takes, check, which pieces can take the moved piece.
          catWhatIf = { kind: "legal", fen: typed.fen, uci: typed.uci, anchor: typed.anchor, replyPv: null, eval: null };
          cat = null;
          const keys = catalogue()
            .claims.filter((c) => c.key.startsWith("whatif."))
            .map((c) => c.key);
          return codeAnswer(keys, true);
        }
      }
      writer.send("status", { phase: "thinking" });
    }
    // Round 8 (run 6 #16, #19): help and an off-topic request are answered by the server alone (no model call, free).
    // (Round 9: classified on the text alone, before any engine work.)
    const qType = catWhatIf ? "whatif" : classifyQuestion(p.question.text, { chipKey: p.question.chipKey });
    if ((qType === "help" || qType === "offtopic") && route().only) return codeAnswer(route().required);

    // Round 9 item I: the model provider loads while the engine works (a longer best line, the null-move threat).
    const provider = (async () => {
      try {
        return { llm: await deps.llm(), ttl: await deps.cacheTtl() };
      } catch (err) {
        return { err };
      }
    })();
    if (!catWhatIf) await prepareEngine();
    if (stop.signal.aborted) return endFromStop();
    if (route().only) return codeAnswer(route().required);

    // Round 9 item I (run 8: median first sentence 3.9 s, all of it waiting for the model): the server's direct answer
    // (the routed question's required claims, verified) goes out before the model is even called; the model's picks
    // follow it. An answer that then gets nothing usable from the model is complete with the direct answer.
    const pre = newRenderer();
    // (The test fault `unverified_twice` at 0 keeps its contract: both drafts fail → the fallback, no direct answer.)
    // (Test faults: `unverified_twice` at 0 keeps its contract, both drafts fail → the fallback; `slow` paces the MODEL's
    // answer for the Stop, abort and two-tab tests, so the direct answer waits for the model's first claim, as before.)
    const lead = deps.earlyLead === false || p.faults.llm === "slow" || (p.faults.llm === "unverified_twice" && (p.faults.unverifiedAt ?? 0) === 0) ? [] : pre.start();
    // (Round 9 item H: after a direct answer of two sentences or more the model adds at most MODEL_EXTRA_SENTENCES:
    // run 8's answers trailed into restated and unasked claims.)
    if (lead.length >= 2) sentenceCap = Math.min(COACH_SENTENCES_MAX, lead.length + MODEL_EXTRA_SENTENCES);
    // (Round 9 follow-up 4d: an opening question's answer is the notes and the structure, no model tail.)
    if (route().noExtra && lead.length > 0) sentenceCap = lead.length;
    if (lead.length > 0) {
      writer.send("status", { phase: "writing" });
      for (const s of lead) {
        if (sentences.length >= COACH_SENTENCES_MAX || stop.signal.aborted) break;
        emitRendered(s);
        // (A turn of the event loop between sentences: a client that went away, or a Stop, ends the answer here.)
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      stages.leadAt = deps.perf() - p.startedAt;
      if (stop.signal.aborted) return endFromStop();
      // (Round 9 follow-up 4d: the direct answer is the whole answer: no model call.)
      if (route().noExtra) return { kind: "complete", truncated: false };
    }

    const loaded = await provider;
    if ("err" in loaded) {
      reportSentry("coach.llm_config", "error", { error: loaded.err instanceof LlmConfigError ? "config" : "unknown" });
      return sentences.length > 0 ? { kind: "complete", truncated: false } : { kind: "fallback", reason: "upstream" };
    }
    const llm: LlmProvider = tracedLlm(loaded.llm, trace, (_req, call) => ({ name: call === 1 ? "answer" : "regenerate", metadata: { attempt: call } }));
    const ttl: CacheTtl = loaded.ttl;

    const c = catalogue();
    const history = historyPairsOf(p.history, PROMPT_VERSION);
    o.provider = llm.name;
    o.promptCache = promptCacheOn();
    o.historyPairs = history.length;
    const base = await coachSpan("coach.prompt", { ttl, history_pairs: history.length }, async () =>
      assemblePrompt({
        ttl,
        catalogue: c,
        gameContext: input ? gameContext(input) : "Context: the player's recent games and training (no single game).",
        turnContext: input ? turnContext(input, aPly) : null,
        history,
        question: p.question.text,
        said: route().required,
      }),
    );

    const llmStarted = deps.perf();
    const first = await draft(llm, 1, base, pre);
    stages.llm = deps.perf() - llmStarted;
    let last: AttemptOutcome = first;
    // Regenerate once, only when the first answer showed nothing (never after a sentence reached the member), and
    // only while there is time for it (round 9 item I: three answers took 9-19 s).
    if ((first.kind === "ok" || first.kind === "max_tokens") && sentences.length === 0 && !stop.signal.aborted && deps.perf() - p.startedAt < REGENERATE_BEFORE_MS) {
      stages.regenerated = true;
      o.failedAttempts.push({ rules: [], attempt: 1 });
      o.regenerated = true;
      writer.send("status", { phase: "rechecking", label: "Re-checking the answer" });
      const again: ChatMessage[] = [...base, ...(first.kind === "ok" && first.message ? [first.message as ChatMessage] : []), regenerateMessage(first.problems)];
      last = await draft(llm, 2, again);
    }
    // Round 8 (live run r8b: an opening question fell back after two unusable drafts): when the model gave nothing
    // usable twice but the server knows the direct answer, the member gets that (verified claims) instead of a fallback.
    // (The test fault `unverified_twice` at 0 keeps its contract, "both drafts fail → the fallback": the fallback UI
    // is still reached for questions with no direct answer, and e2e drives it with that fault.)
    const forcedFallback = p.faults.llm === "unverified_twice" && (p.faults.unverifiedAt ?? 0) === 0;
    if ((last.kind === "ok" || last.kind === "max_tokens") && sentences.length === 0 && !stop.signal.aborted && !forcedFallback && route().required.length > 0) {
      const c2 = catalogue();
      for (const x of renderAnswer(c2, [], { maxSentences: COACH_SENTENCES_MAX, required: route().required, core: route().core, avoid: route().avoid, recent: recentKeys(), recentText }).sentences) emitRendered(x);
      if (sentences.length > 0) return { kind: "complete", truncated: false };
    }
    switch (last.kind) {
      case "ok":
        return sentences.length > 0 ? { kind: "complete", truncated: false } : { kind: "fallback", reason: "unverified" };
      case "limit":
        return { kind: "complete", truncated: true };
      case "max_tokens":
        return sentences.length > 0 ? { kind: "complete", truncated: true } : { kind: "fallback", reason: "unverified" };
      case "aborted":
        return endFromStop();
      case "refusal":
        o.refusalCategory = (last.category ?? "content_filter").toLowerCase().replace(/[^a-z0-9_.:-]/g, "_").slice(0, 64) || "content_filter";
        if (sentences.length > 0) return { kind: "complete", truncated: true };
        return { kind: "fallback", reason: "refusal" };
      case "error":
        return endFromError(last.err);
    }
  };

  const run = async (): Promise<AnswerOutcome> => {
    // Round 9 item J/I (run 8 #1: a reused answer took 5.5 s with every frame at once): the response (its headers) goes
    // back before any CPU work of the answer, so the client's 4 s hedge never re-sends a question that is being answered.
    await new Promise<void>((resolve) => setImmediate(resolve));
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
    // Coach round 11 (judge 11): the lease on this answer's row, renewed while this instance streams it.
    const leaseTimer = setInterval(() => {
      if (stop.signal.aborted) return;
      Promise.resolve(deps.db.$queryRaw(leaseRenewSql(p.coachMessageId, ctx.now, deps.perf() - p.startedAt))).catch(() => undefined);
    }, deps.timeouts.leaseRenewMs ?? LEASE_RENEW_MS);
    let polling = false;
    const stopPoll = setInterval(() => {
      if (stop.signal.aborted || polling) return;
      polling = true;
      stopRequested(deps.db, stopProbeSql(p.coachMessageId), ctx.now)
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
      // Round 7 D1: the bank card's own text (stored verified, else P5's read-time text of the same mistake row).
      const storedExplain =
        storedSource === "review"
          ? reviewWhy
          : storedSource === "bank" && game
            ? (await bankTextAt(deps.db, p.viewer.id, game.gameId, p.question.ply)).sentences.map((t) => ({ t, v: true }) as Sentence)
            : [];
      const passes = (list: readonly Sentence[]) => {
        if (list.length === 0) return false;
        const failed = list.filter((x) => x.v).map((x) => verifySentence(x.t.slice(0, COACH_SENTENCE_MAX), storedScope())).filter((r) => !r.ok);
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
      } else if (p.question.kind === "explain" && game && explainKeys(catalogue(), p.question.ply).length > 0) {
        // Round 7 D1/D2: an explanation with no stored text that passes is the move's own claims, by code: never a
        // model call, never counted (plan T2, the help's "explanations of your key moments don't count").
        writer.send("meta", { ...p.meta, model: "stored" });
        writer.send("status", { phase: "writing" });
        o.stored = true;
        const c = catalogue();
        const items = explainKeys(c, p.question.ply).map((k) => ({ claim: c.claims.find((x) => x.key === k)!.id, say: null }));
        for (const s of renderAnswer(c, items, { maxSentences: COACH_SENTENCES_MAX }).sentences) emitRendered(s);
        end = sentences.length > 0 ? { kind: "complete", truncated: false } : { kind: "fallback", reason: "unverified" };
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
      clearInterval(leaseTimer);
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
      // (Round 10: a reuse of a reused answer does not carry its "Next, you can ask …" twice.)
      if (replay && ((s as StoredSentence).a?.k ?? []).every((k) => k === "meta.next") && (s as StoredSentence).a) continue;
      const i = sentences.length;
      const text = s.t.slice(0, COACH_SENTENCE_MAX);
      const assembly = (s as StoredSentence).a ?? null;
      // Coach catalogue: a reused chip answer is rendered again from today's catalogue by its claim keys; a sentence
      // whose claims are gone keeps its stored text (same prompt version: it was built from verified claims).
      // FIX-3 S2 / FIX-C: a reused answer keeps the checks it was verified with; stored review or bank text gets the
      // checks of today's verifier (the caller made sure every sentence of it passes).
      // Round 9 item I (run 8 #1: the first reuse of a session took 5.5 s): a reused answer of this prompt version is
      // shown as it was stored, re-checked in the plain verify scope (no claim catalogue is built for it).
      // (Reuse is keyed on this prompt version: the sentences were verified by today's catalogue and verifier, with the
      // engine lines of their own turn, which a plain re-check would not have: run 8 #7's reuse lost the real threat.)
      let checks = replay ? (s.c ?? []) : undefined;
      if (!checks) {
        const again = verifySentence(text, replay ? scope() : storedScope());
        if (!again.ok) continue;
        checks = again.checks.slice(0, 12).map((c) => ({ san: c.san.slice(0, 10), source: c.source }));
      }
      sentences.push({ t: text, v: true, c: checks, ...(assembly ? { a: assembly } : {}) });
      if (firstAt === null) {
        firstAt = deps.perf();
        o.firstSentenceMs = Math.round(firstAt - p.startedAt);
      }
      writer.send("sentence", { i, text, verified: true, checks });
    }
    if (ann && sentences.length > 0 && (ann.arrows.length > 0 || ann.squares.length > 0 || ann.line)) {
      for (const f of annotationFrames(sentences.map((x) => ({ text: x.t, checks: x.c ?? [] })), ann)) writer.send("annotation", f);
      mergeAnnotations(annotations, ann);
    }
    // Round 9 follow-up 4e (#7, #20: the same answer again and nothing more): a reused answer ends with the next step.
    // (Round 10: not on the general thread, where "the engine's line from here" points at no position.)
    if (replay && sentences.length > 0 && sentences.length < COACH_SENTENCES_MAX && p.question.scope === "game") {
      const asked = p.history.filter((h) => h.role === "USER" && typeof h.text === "string").map((h) => h.text as string);
      const next = nextStepText(classifyQuestion(p.question.text, { chipKey: p.question.chipKey }), asked);
      if (next && verifySentence(next, storedScope()).ok) {
        const i = sentences.length;
        sentences.push({ t: next, v: true, c: [], a: { k: ["meta.next"] } });
        writer.send("sentence", { i, text: next, verified: true, checks: [] });
      }
    }
    return sentences.length > 0 ? { kind: "complete", truncated: false } : { kind: "fallback", reason: "unverified" };
  };

  const finish = async (end: End, model: string | null): Promise<AnswerOutcome> => {
    const cost = answerCostOf(calls, deps.prices());
    if (cost.unknownModels.length > 0) reportCostUnknown(cost.unknownModels, "chat");
    const latencyMs = Math.round(deps.perf() - p.startedAt);
    // Round 8 (run 6: the poem, "help" and the injection were counted): a decline, or an answer with no chess claim in
    // it, is not counted.
    const substantive = sentences.some((x) => (x.a?.k ?? []).some((k) => !k.startsWith("meta.")));
    // Round 9 item J: a stopped answer counts only when a chess claim had already been shown (the member got an answer).
    // Round 10 (item 10): the retry of an answer that was stopped after a chess claim (and counted then) is not counted
    // again (run 9 #22: Stop after the first sentence, then Try again cost 2 questions).
    const counted = (end.kind === "complete" || (end.kind === "aborted" && stopSource !== null)) && !o.replay && !o.stored && (calls.length > 0 || stages.leadAt !== null) && substantive && !(routed?.route.free ?? false) && !p.retryOfCounted;
    // Round 9 item J (run 8: Stop then Try again → 429 coach-burst): an attempt stopped before any text gives its burst
    // hit back.
    if (end.kind === "aborted" && sentences.length === 0) ctx.after(() => refundRateLimit(coachBurstRateLimit(), { clerkUserId: p.viewer.clerkUserId, ip: null }));
    // Round 11 (judge 14): an answer that made no model call and was not counted (reused, help, off-topic, stored)
    // gives its burst hit back, within the `coach-free` bucket.
    else if (!counted && calls.length === 0 && end.kind !== "error") ctx.after(() => refundFreeAnswer(p.viewer));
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
    o.verified = end.kind === "complete" && !end.nonAnswer;
    o.truncated = end.kind === "complete" && end.truncated;
    o.counted = counted;
    o.sentences = kept.length;
    o.tokens = cost.tokens;
    o.costMicroUsd = cost.microUsd;
    o.latencyMs = latencyMs;
    o.fallbackReason = reason;
    o.model = model;
    // Round 9 item I: one line per answer with where the time went (ms from the request's start, or spent in a stage).
    const ms = (x: number | null) => (x === null ? null : Math.round(x));
    const timing: CoachTiming = {
      prestream_ms: ms(prestreamMs),
      engine_ms: ms(stages.engine),
      threat_engine_ms: ms(stages.threatEngine),
      catalogue_ms: ms(stages.catalogue),
      catalogue_builds: stages.catalogueBuilds,
      lead_at_ms: ms(stages.leadAt),
      first_sentence_ms: o.firstSentenceMs,
      llm_first_token_at_ms: ms(stages.llmFirstToken),
      model_sentence_at_ms: ms(stages.modelSentenceAt),
      llm_ms: ms(stages.llm),
      regenerated: stages.regenerated,
      total_ms: latencyMs,
      status: end.kind,
    };
    // (info goes to Sentry Logs only; a slow answer is a warning, so it reaches the runtime logs with its breakdown.)
    if ((o.firstSentenceMs ?? 0) > SLOW_FIRST_SENTENCE_MS || latencyMs > SLOW_TOTAL_MS) logger.warn("coach.slow_answer", timing);
    else logger.info("coach.timing", timing);
    timingSink?.(timing);
    try {
      await coachSpan("coach.persist", { status, counted }, () => persistFinal(deps.tx, {
        userId: p.viewer.id,
        coachMessageId: p.coachMessageId,
        threadId: p.threadId,
        now: ctx.now,
        status,
        sentences: kept,
        verified: end.kind === "complete" && !end.nonAnswer,
        fallback: fallback ? { reason: fallback.reason, text: fallback.text, engineLine: fallback.engineLine } : null,
        annotations: kept.length > 0 && (annotations.arrows.length > 0 || annotations.squares.length > 0 || annotations.line) ? annotations : null,
        model,
        tokens: chargeTokens(cost.tokens),
        costMicroUsd: cost.microUsd,
        latencyMs,
        firstSentenceMs: o.firstSentenceMs,
        toolRounds: o.toolRounds,
        regenerated: o.regenerated,
        failedRules: p.profileKey ? [...o.failedRules, p.profileKey] : o.failedRules,
        promptVersion: PROMPT_VERSION,
        day: p.quota.today,
        counted,
        claimedAt: ctx.now,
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
      if (stopSource === "beacon") writer.send("done", { verified: kept.length > 0, counted, truncated: true, stopped: true });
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
    writer.send("done", { verified: end.kind === "complete" && !end.nonAnswer, counted, truncated: end.kind === "complete" && end.truncated, stopped: false });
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
  if (trace) {
    ctx.after(async () => {
      const out = await done;
      await sendCoachTrace(trace, {
        output: { status: out.status, sentences: out.status === "fallback" ? [] : sentences.map((x) => x.t), ...(out.fallbackReason ? { fallback: out.fallbackReason } : {}) },
        metadata: {
          status: out.status,
          verified: out.verified,
          truncated: out.truncated,
          counted: out.counted,
          regenerated: out.regenerated,
          sentences: out.sentences,
          fallback_reason: out.fallbackReason ?? "none",
          ...(out.failedRules.length > 0 ? { failed_rules: out.failedRules.join(",").slice(0, 150) } : {}),
          ...(out.stopSource ? { stop_source: out.stopSource } : {}),
          ...(out.refusalCategory ? { refusal_category: out.refusalCategory } : {}),
          model: out.model ?? "none",
          cost_micro_usd: out.costMicroUsd,
          first_sentence_ms: out.firstSentenceMs,
          latency_ms: out.latencyMs,
        },
        ...(out.status === "failed" ? { level: "ERROR" as const, statusMessage: "failed" } : out.status === "fallback" ? { level: "WARNING" as const, statusMessage: `fallback: ${out.fallbackReason ?? "unknown"}` } : out.status === "aborted" ? { statusMessage: "stopped" } : {}),
      });
    });
  }
  return sseResponse(writer, prestreamMs, p.timing);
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
  await captureCoachServerEvent("coach_answer_completed", completedProps(o, q, quota, viewer), viewer.ref);
  for (const f of o.failedAttempts) {
    const rules = rulesOf(f.rules);
    if (rules.length > 0) await captureCoachServerEvent("coach_verification_failed", { rules, attempt: f.attempt, kind: q.kind }, viewer.ref);
  }
  for (const t of o.tools) {
    await captureCoachServerEvent("coach_tool_called", { tool: t.tool, ms: Math.max(0, Math.round(t.ms)), cached: t.cached, ok: t.ok, source: t.source }, viewer.ref);
  }
  if (o.refusalCategory) await captureCoachServerEvent("coach_refusal", { category: o.refusalCategory, fallbackServed: o.fallbackReason === "refusal" }, viewer.ref);
}
