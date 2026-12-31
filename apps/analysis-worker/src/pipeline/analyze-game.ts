// ANALYZE_GAME (phase-03 plan §8.12 "Run ANALYZE_GAME", §8.14, §10; task C5).
//
//   load (1 statement; games → RUNNING) → guards (SKIPPED) → replay → resume point / regrade path → band
//   → pass 1 (cache → engine, MultiPV 2, every position; a checkpoint every 10 plies; progress frames)
//   → classify → `analysis:writing` → pass 2 (≤ 6 positions at 1M nodes MultiPV 3, ≤ 60 s: the key-moment and
//   brilliant candidates before and after the ply, and the legend divergence) → grade + moments + texts (CA)
//   → P5 J1: the Mistake Bank rows (candidates, puzzle lines with ≤ 3 engine searches each, themes; extract/)
//   → the final batch (one request, J1's statements appended through final-batch/p05-bank.ts)
//   → events (per game for band ≥ 80 or watched, else `analysis:batch`; P5: `bankAdded` / `bankDue` read from the
//     batch's own rows, null when the response was lost or J1 was off)
//   → telemetry (`analysis_started` / `analysis_ready`, Sentry spans and metrics).
//
// Pass 2 overwrites the arrays at the positions it searched (`evals`, `second`, `best`), so the stored arrays are
// exactly what the grade was computed from and an engine-free regrade (§8.14) reproduces it (WP-A's contract).
//
// Failures throw: a JobError with its contract code, EngineFailed (`engine_failed`), anything else `internal`; the
// runner writes the back-off, marks the game FAILED and emits `analysis:failed`. SIGTERM stops at the next position:
// the progress since the last checkpoint is checkpointed, then JobAborted releases the job without counting the
// attempt. A job lost to the reaper writes nothing more.
//
// Test faults (§7.9, §12.3; dev/test only): `fail_at_ply:n` fails the attempt when n plies are graded,
// `stall_at_ply:n` stops heart-beating there and holds the job past the reaper's limit before failing it
// `worker_stalled`, `engine_crash:n` kills the engine before the next n searches, `pause_at:<phase>:<ms>` waits at
// the start of `pass1`, `writing` (pass 2) or `write` (the final batch).
import { gradeAnalysis, type AnalysisMember, type AnalysisResult } from "@repo/chess-analysis/analysis";
import { classifyGame, gradeCodes } from "@repo/chess-analysis/classify";
import { decodeMove, errorJudgementOf, moverAt, type Color } from "@repo/chess-analysis/codec";
import { acceptMoves, pass2Candidates } from "@repo/chess-analysis/moments";
import { regradeAnalysis } from "@repo/chess-analysis/regrade";
import { replayUci, type Replay } from "@repo/chess-analysis/replay";
import type { LineFacts } from "@repo/chess-analysis/review";
import { cleanLossEndOf } from "@repo/chess-analysis/text/clean";
import { analysisEngine, ENGINE_PROFILE, GRADING_VERSION, profileOf } from "@repo/chess-analysis/version";
import { checkpointSpacing, isCheckpointPly } from "@repo/contracts/http/plain";
import { ANALYSIS_MIN_PLIES, bandOf, streamsProgress } from "@repo/contracts/internal/jobs";
import type { AnalysisFailureCode } from "@repo/contracts/http/review";
import { analysisDoneDedupeKey } from "@repo/contracts/socket/analysis";
import { buildReviewContent, LinesV1 } from "@repo/db/json";
import type { Fault } from "../config/faults";
import { evalSourceOf, hintedPass1, usableHint } from "../import/eval-hint";
import {
  doneStatement,
  inputsGuardStatement,
  isInputsChanged,
  lockGuardStatement,
  REAP_STALE_SEC,
  rescheduleStatement,
  rescheduleToken,
} from "../queue/outcome";
import { buildEvent } from "../socket/events";
import { JobAborted, JobError, type JobContext, type JobHandler } from "../jobs/types";
import type { ProductEvents } from "../obs/posthog";
import type { FailureHookInput } from "../jobs/types";
import type { BatchAccumulator } from "./batch-events";
import { buildBankPlan, type BankPlan, type ExtractSource } from "../extract/extractMistakes";
import { lineSearchers } from "../extract/lineBuilder";
import { bankOutcome, type MemberBankOutcome } from "../extract/outcome";
import {
  extensionRowsOf,
  FINAL_BATCH_EXTENSIONS,
  planExtensions,
  reportCommitted,
  type ExtensionPlan,
  type FinalBatchExtension,
} from "./final-batch";
import type { BankEmit } from "./batch-events";
import { divergenceOf, evalAtDivergence, legendPosition, memberFacts, type MemberFacts } from "./legend";
import type { WeaknessBatchPlan } from "./final-batch/types";
import { weaknessBatchPlan, type WeaknessAnalyzeDeps } from "../weakness/analysis";
import { healReadStatement } from "../weakness/heal";
import { sideInputsOf, sideInputsUpdateStatement, type SideInputsRow } from "../weakness/inputs";
import { WEAKNESS_LINES_BUDGET_MS } from "../weakness/settings";
import { analysisTriggerStatement } from "../weakness/triggers";
import { fromPrisma, stmt, type Row, type Statement } from "../db/client";
import { weaknessLinesSql } from "@repo/db/weakness-jobs";
import { openingOf, type OpeningBook, type OpeningIndex } from "./openings";
import { fromInitialPosition, planPositions, type PositionPlan } from "./positions";
import { ProgressStream } from "./progress";
import { medianDepth, Searcher, type PositionEval } from "./search";
import type { AnalysisStore } from "./store";
import { accountHookEnabled, afterAnalysis } from "../jobs/account/after-analysis";
import type { AnalysisArrays, AnalysisIdentity, ComparisonWrite, GameMember, LoadedGame, MemberWrite } from "./types";

/**
 * Checkpoints (§8.12 step 5, P3-D6): every 10 graded plies, spread out on games over 70 plies so a game writes at
 * most 6 (the §9.1 budget of ≤ 10 statements: claim, load, ≤ 6 checkpoints, final, drain end). The spacing is a
 * shared contract (`checkpointSpacing`): the live client uses it to know when A1 can hold newer plies.
 */
export { checkpointSpacing, isCheckpointPly };
/** `stall_at_ply`: hold the job this long without a heartbeat (past the reaper's 3 minutes) before failing it. */
export const STALL_HOLD_MS = (REAP_STALE_SEC + 30) * 1000;
/** Reasons whose run measures `readyMs` / `ms_from_game_end` (regrades, backfills and smoke runs are excluded). */
const MEASURED_REASONS = new Set(["live_end", "bot_end", "opened"]);
const MAX_MS = 86_400_000;
const FAILURE_CODES: readonly AnalysisFailureCode[] = ["engine_failed", "worker_stalled", "timeout", "internal"];

/** P5 J1 switches (env BANK_EXTRACT_ENABLED, BANK_LINE_NODES; phase-05 plan §7.8). */
export interface BankExtractSettings {
  enabled: boolean;
  lineNodes: number;
}

export interface AnalyzeDeps {
  store: AnalysisStore;
  book: OpeningBook;
  batch: BatchAccumulator;
  events: ProductEvents;
  extensions?: readonly FinalBatchExtension[];
  /** P5 J1; absent = off (the analysis completes, the backfill extracts later). */
  bank?: BankExtractSettings;
  /**
   * P6 (phase-06 plan §7.4.1, §7.4.4): the weakness input columns and the `analysis` trigger in the final batch, the
   * progress frame and `first_build` after the commit. Absent (or WEAKNESS_JOBS_ENABLED off) = none of them.
   */
  weakness?: WeaknessAnalyzeDeps;
}

/** The P5 emit values per member ref, from a committed batch; null = unknown (lost response, J1 off). */
type BankByRef = ReadonlyMap<string, MemberBankOutcome> | null;

type Ctx = JobContext<"ANALYZE_GAME">;

/** Why a loaded game is not analysed (§8.12 step 1), or null. */
/** The Postgres error code of a driver error (23503: a foreign key the write needs is gone). */
const codeOf = (e: unknown): unknown => (typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined);

export function skipReasonOf(game: LoadedGame): string | null {
  if (game.status !== "COMPLETED") return `status_${game.status.toLowerCase()}`;
  if (game.moves.length === 0) return "no_moves";
  if (game.moves.length < ANALYSIS_MIN_PLIES || game.plyCount < ANALYSIS_MIN_PLIES) return "too_short";
  return null;
}

function memberResult(m: GameMember): AnalysisMember["result"] {
  return m.result === "WIN" ? "win" : m.result === "LOSS" ? "loss" : m.result === "DRAW" ? "draw" : null;
}

const clampMs = (ms: number) => Math.max(0, Math.min(MAX_MS, Math.round(ms)));

function emptyArrays(): AnalysisArrays {
  return { evals: [], second: [], best: [], judgements: [] };
}

function copyArrays(a: AnalysisArrays): AnalysisArrays {
  return { evals: [...a.evals], second: [...a.second], best: [...a.best], judgements: [...a.judgements] };
}

/**
 * The stored partial analysis this run continues from (§8.12 step 3): same engine build and profile, same grading
 * version, same game length, arrays of the checkpoint's shape. Anything else starts over from ply 0.
 */
export function resumeFrom(
  game: LoadedGame,
  engineId: string,
  totalPlies: number,
): { graded: number; arrays: AnalysisArrays } {
  const a = game.analysis;
  if (!a || a.completed || a.engine !== engineId || a.version !== GRADING_VERSION || a.totalPlies !== totalPlies) {
    return { graded: 0, arrays: emptyArrays() };
  }
  const r = a.gradedPlies;
  const fits =
    r > 0 &&
    r <= totalPlies &&
    a.evals.length >= r + 1 &&
    a.second.length >= r + 1 &&
    a.best.length >= r + 1 &&
    a.judgements.length >= r;
  if (!fits) return { graded: 0, arrays: emptyArrays() };
  return {
    graded: r,
    arrays: {
      evals: a.evals.slice(0, r + 1),
      second: a.second.slice(0, r + 1),
      best: a.best.slice(0, r + 1),
      judgements: a.judgements.slice(0, r),
    },
  };
}

/** A completed analysis of the current engine profile is re-graded without the engine (§8.14). */
export function canRegrade(game: LoadedGame, totalPlies: number): boolean {
  const a = game.analysis;
  return (
    a !== null &&
    a.completed &&
    profileOf(a.engine) === ENGINE_PROFILE.id &&
    a.totalPlies === totalPlies &&
    a.evals.length === totalPlies + 1 &&
    a.second.length === totalPlies + 1 &&
    a.best.length === totalPlies + 1
  );
}

/** The previous attempt's failure code from `jobs."lastError"` ("<code>: …"), or null. */
export function previousFailure(lastError: string | null): AnalysisFailureCode | null {
  const code = lastError?.split(":")[0]?.trim();
  return code && (FAILURE_CODES as readonly string[]).includes(code) ? (code as AnalysisFailureCode) : null;
}

/** The member colours of a loaded game (the sides whose errors the weakness lines are searched for). */
function memberSides(game: Pick<LoadedGame, "members">): ReadonlySet<Color> {
  return new Set(game.members.map((m) => m.color));
}

/** FIX-3: why a job's weakness searches stopped early (null: every wanted line was searched). */
export type LinesCut = "budget" | "engine" | null;

/** FIX-3 (D-P6-FIX3-10): a `weakness_lines` refresh the kill switch paused runs again this much later. */
export const LINES_PAUSED_SEC = 86_400;

/**
 * FIX-3 (D-P6-FIX3-9): an analysis or regrade whose weakness searches were cut short arms a `weakness_lines` refresh
 * of the game in its own final batch (the row stays eligible: the refresh searches the lines later, on its own job).
 */
export function linesRefreshArm(game: Pick<LoadedGame, "id" | "ref">, cut: LinesCut): Statement[] {
  return cut ? [fromPrisma(weaknessLinesSql([{ gameId: game.id, gameRef: game.ref }]))] : [];
}

/**
 * FIX-3: the `weakness_lines` batch's guard (after the job's lock guard): the game's analysis is still the finished one
 * this job read (same `completedAt`), held FOR SHARE until the commit, so a regrade or re-analysis that committed in
 * between is never overwritten with inputs of the older analysis, and one that commits later waits and writes its own.
 */
export function linesAnalysisGuardStatement(gameId: string, read: Row): Statement {
  return inputsGuardStatement(
    `(SELECT count(*) FROM (SELECT 1 FROM game_analyses WHERE "gameId" = $1::bigint AND "completedAt" IS NOT NULL
                               AND "completedAt"::text = $2::text FOR SHARE) held) = 1`,
    [gameId, typeof read.completedAtText === "string" ? read.completedAtText : null],
  );
}

/** P6 FIX-2 `weakness_lines`: the game's members (user id, colour, result) with an analysed side. */
export function linesMembersStatement(gameId: string): Statement {
  return stmt(
    `SELECT gp."userId"::text AS "userId", gp.color, gp.result::text AS result
   FROM game_players gp WHERE gp."gameId" = $1::bigint AND gp.accuracy IS NOT NULL`,
    [gameId],
  );
}

export function analyzeGameHandler(deps: AnalyzeDeps): JobHandler<"ANALYZE_GAME"> {
  const extensions = deps.extensions ?? FINAL_BATCH_EXTENSIONS;
  return {
    kind: "ANALYZE_GAME",
    // fix-r27: its own transaction (`job.analyze`), failure count and finished-run duration (runner.ts sends no second one).
    selfReports: ["span", "fail", "duration"],
    run: (ctx) => {
      const tags = {
        kind: "ANALYZE_GAME",
        attempt: ctx.job.attempts,
        priority: ctx.job.priority,
        band: bandOf(ctx.job.priority),
        profile: ENGINE_PROFILE.id,
      };
      return ctx.telemetry.span("job.analyze", tags, () => new Run(ctx, deps, extensions).go(), { transaction: true });
    },
    onFailed: (input) => onAnalysisFailed(deps, input),
  };
}

/** After the runner's fail write: telemetry, and the background band's `analysis:batch` count. */
function onAnalysisFailed(deps: AnalyzeDeps, input: FailureHookInput<"ANALYZE_GAME">): void {
  const { failed, code, ctx } = input;
  if (!failed?.game) return;
  const members = failed.game.members;
  if (members[0]) {
    deps.events.capture("analysis_failed", members[0], {
      code,
      attempt: Math.max(1, Math.min(10, failed.attempts)),
      failed_at_ply: Math.min(failed.game.gradedPlies, 1_200),
      retryable: failed.status === "QUEUED",
    });
  }
  ctx.telemetry.metric("count", "worker.job.fail", 1, { kind: "ANALYZE_GAME", code });
  if (!streamsProgress(ctx.job.priority, ctx.isWatched(failed.game.ref))) {
    deps.batch.add(members, failed.game.ref, "failed");
    void deps.batch.flushDue();
  }
}

class Run {
  private readonly startedMs: number;
  private readonly fault: Fault | null;
  private stream: ProgressStream | null = null;
  /** The loaded game's members (the P6 progress frames after the commit). */
  private loadedMembers: readonly GameMember[] = [];
  private searcher: Searcher | null = null;
  private lastCheckpoint = 0;

  constructor(
    private readonly ctx: Ctx,
    private readonly deps: AnalyzeDeps,
    private readonly extensions: readonly FinalBatchExtension[],
  ) {
    this.startedMs = ctx.clock.now();
    this.fault = ctx.takeFault(ctx.payload.gameRef);
  }

  private get gameRef(): string {
    return this.ctx.payload.gameRef;
  }

  private streams(): boolean {
    return streamsProgress(this.ctx.job.priority, this.ctx.isWatched(this.gameRef));
  }

  private span<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.ctx.telemetry.span(name, { kind: "ANALYZE_GAME" }, fn);
  }

  private async pauseAt(phase: string): Promise<void> {
    if (this.fault?.kind === "pause_at" && this.fault.phase === phase) {
      this.ctx.log.warn("test fault: pause", { phase, ms: this.fault.ms });
      await this.ctx.clock.sleep(this.fault.ms, this.ctx.signal);
    }
  }

  async go(): Promise<"done"> {
    const { ctx } = this;
    if (this.fault?.kind === "engine_crash") ctx.engine?.injectCrash(this.fault.count);
    // P6 FIX-2: a weakness lines refresh never loads the game for analysis (that marks it RUNNING).
    if (ctx.payload.reason === "weakness_lines") return this.linesRefresh();
    const game = await this.span("load", () => this.deps.store.load(ctx.payload.gameId, ctx.job.id));
    if (!game) {
      if (await this.endIfGone()) return "done";
      throw new JobError("internal", "the game no longer exists", { terminal: true });
    }
    this.loadedMembers = game.members;
    try {
      return await this.analyse(game);
    } catch (error) {
      // An import purge (or an account's cascade) deleted the game mid-analysis: the checkpoint or the final batch
      // meets the foreign key. The job ends quietly instead of failing twice (regression: p04-analyze-purged-game).
      if (codeOf(error) === "23503" && (await this.endIfGone())) return "done";
      throw error;
    }
  }

  /** AnalysisStore.gone: ends the job DONE `{skipped: "game_gone"}` when the game row no longer exists. */
  private async endIfGone(): Promise<boolean> {
    const { ctx } = this;
    const ended = await this.span("write", () => this.deps.store.gone({ jobId: ctx.job.id, me: ctx.me, gameId: ctx.payload.gameId }));
    if (ended) {
      await this.stream?.drain();
      ctx.log.info("analysis ended: the game was deleted", { gameRef: this.gameRef });
    }
    return ended;
  }

  private async analyse(game: LoadedGame): Promise<"done"> {
    const { ctx } = this;
    const reason = skipReasonOf(game);
    let replay: Replay | null = null;
    if (!reason) {
      try {
        replay = replayUci(game.startingFen, game.moves);
      } catch {
        replay = null;
      }
    }
    if (reason || !replay) return this.skip(game, reason ?? "unreplayable");

    const n = replay.uci.length;
    const priority = ctx.job.priority;
    if (canRegrade(game, n)) {
      this.started(game, 0);
      return this.regrade(game, replay);
    }
    if (!ctx.engine) throw new JobError("internal", "no engine in this worker", { terminal: true });
    const engineId = analysisEngine(ctx.engine.buildId);
    const resume = resumeFrom(game, engineId, n);
    this.started(game, resume.graded);
    ctx.log.info("analysis started", { gameRef: this.gameRef, plies: n, resumedFrom: resume.graded, priority });

    const book = await this.deps.book.get();
    const facts = memberFacts({
      legend: game.legend,
      comparisons: game.comparisons,
      members: game.members,
      startFen: game.startingFen,
      startPly: game.startPly,
      moves: replay.uci,
    });
    const identity: AnalysisIdentity = {
      version: GRADING_VERSION,
      engine: engineId,
      nodesPass1: ENGINE_PROFILE.pass1.nodes,
      nodesPass2: ENGINE_PROFILE.pass2.nodes,
      totalPlies: n,
    };
    const positions = planPositions(replay);
    const searcher = new Searcher({
      engine: ctx.engine,
      cache: ctx.evalCache,
      lag: ctx.lag,
      signal: ctx.signal,
      fromInitial: fromInitialPosition(replay),
    });
    this.searcher = searcher;
    const memberRefs = game.members.map((m) => m.userRef);
    this.stream = new ProgressStream({
      emitter: ctx.emitter,
      clock: ctx.clock,
      gameRef: this.gameRef,
      totalPlies: n,
      memberRefs,
      streams: () => this.streams(),
      depthP50: () => medianDepth(searcher.stats.depths) ?? 0,
    });

    // ── pass 1 ───────────────────────────────────────────────────────────────────────────────────────────────
    await this.pauseAt("pass1");
    const arrays = resume.arrays;
    this.lastCheckpoint = resume.graded;
    this.stream.start(resume.graded, arrays);
    const newFacts = facts.filter((f) => !f.stored);
    let factsPending = newFacts.length > 0;
    const pass1Ms0 = ctx.clock.now();
    // P6 (FIX-1): the pass-1 PV of every position searched here, so a member error without a stored pass-2 line is
    // tagged from a full line, as the J5 baseline tags every error (weaknessLines fills the plies this run did not
    // search: a resumed run's earlier plies, an eval-hinted import).
    const pass1Pv: Array<readonly string[] | undefined> = [];
    // P4: an imported Lichess game whose export evaluated every ply skips pass 1's searches (import/eval-hint.ts).
    const hint = usableHint(ctx.payload.evalHint, n, resume.graded);
    await this.span("pass1", async () => {
      if (hint) {
        const start = await searcher.evaluate(positions[0] as PositionPlan, ENGINE_PROFILE.pass1, { pass1: true });
        pass1Pv[0] = start.lines[0]?.pv;
        Object.assign(arrays, hintedPass1(hint, start, positions.map((p) => p.terminal)));
        return;
      }
      // No per-game `ucinewgame` here: the Searcher clears the engine before every search (history-independent facts).
      for (let i = arrays.evals.length; i <= n; i++) {
        await this.safePoint({
          game,
          identity,
          arrays,
          replay: replay!,
          book,
          graded: Math.max(0, i - 1),
          newFacts: factsPending ? newFacts : [],
        });
        const pos = positions[i] as PositionPlan;
        const e = await searcher.evaluate(pos, ENGINE_PROFILE.pass1, { pass1: true });
        pass1Pv[i] = e.lines[0]?.pv;
        arrays.evals[i] = e.eval;
        arrays.second[i] = e.second;
        arrays.best[i] = e.best;
        if (i === 0) continue;
        const graded = i;
        await this.faultAt(graded);
        const checkpointDue = isCheckpointPly(graded, n);
        const frameDue = this.stream!.wants(graded);
        if (checkpointDue || frameDue) arrays.judgements = this.streamGrades(replay!, arrays, book, graded);
        if (checkpointDue) {
          await this.checkpoint({ game, identity, arrays, graded, newFacts: factsPending ? newFacts : [] });
          factsPending = false;
        }
        if (frameDue) this.stream!.update(graded, arrays);
      }
    });
    const pass1Ms = ctx.clock.now() - pass1Ms0;
    arrays.judgements = this.streamGrades(replay, arrays, book, n);
    this.stream.flush(n, arrays);
    const pass1Arrays = copyArrays(arrays);

    // ── pass 2 ───────────────────────────────────────────────────────────────────────────────────────────────
    await this.stream.drain();
    if (this.streams())
      await ctx.emitter.emit("analysis:writing", buildEvent("analysis:writing", { gameRef: this.gameRef }), memberRefs);
    await this.pauseAt("writing");
    const pass2Ms0 = ctx.clock.now();
    // The legend evals are searched only while some member's facts still lack them.
    const divergence = facts.some((f) => f.facts.evalAtDivergence === null) ? divergenceOf(facts) : null;
    const { lines, searched, legendEvals } = await this.span("pass2", () =>
      this.pass2({
        game,
        replay: replay!,
        positions,
        arrays,
        pass1Arrays,
        book,
        identity,
        divergence,
        newFacts: factsPending ? newFacts : [],
        // Pass 2's own progress (dev pass D3: ~10 s on the dev box that the card spent at 95 %).
        onStep: (at, of) =>
          this.streams()
            ? ctx.emitter
                .emit("analysis:writing", buildEvent("analysis:writing", { gameRef: this.gameRef, at, of }), memberRefs)
                .then(() => undefined)
            : Promise.resolve(),
      }),
    );
    const pass2Ms = ctx.clock.now() - pass2Ms0;

    // ── grade, moments, texts ────────────────────────────────────────────────────────────────────────────────
    const result = await this.span("classify", async () =>
      gradeAnalysis({
        startFen: game.startingFen,
        startPly: game.startPly,
        moves: replay!.uci,
        evals: arrays.evals,
        second: arrays.second,
        best: arrays.best,
        lines,
        isBook: (epd) => book.book.has(epd),
        members: game.members.map((m) => ({
          side: m.color,
          result: memberResult(m),
          end: m.result === "LOSS" ? cleanLossEndOf(game.endMethod) : null,
          legend: this.legendFor(m, facts, game),
        })),
      }),
    );
    arrays.judgements = result.judgements;
    const comparisons: ComparisonWrite[] = facts.map((f) => {
      const evals = legendEvals ? evalAtDivergence(f.color, legendEvals.game, legendEvals.legend) : null;
      if (evals && f.facts.divergencePly !== null)
        return { userId: f.userId, facts: { ...f.facts, evalAtDivergence: evals }, ready: true };
      return { userId: f.userId, facts: f.facts, ready: false };
    });
    const members = await this.span("text", async () => this.memberWrites(game, result));
    const bank = this.deps.bank?.enabled
      ? await this.span("extract", () => this.extractBank(game, replay!, arrays, result, searcher))
      : null;
    // No span of its own: the analysis's span list is P3's (its searches show in the job's engine time and in the
    // `worker.weakness.line_searches` count).
    // FIX-3 (D-P6-FIX3-9): isolated: bounded by the weakness lines budget, a failed search ends them as "no line" and
    // the final batch arms a `weakness_lines` refresh of this game instead of failing the analysis.
    const linesCut = this.deps.weakness?.settings.enabled
      ? (await this.weaknessLines(memberSides(game), replay!, positions, result, arrays.best, pass1Pv, searcher)).cut
      : null;
    const plan = planExtensions(this.extensions, {
      gameId: game.id,
      gameRef: game.ref,
      startPly: game.startPly,
      moves: replay!.uci,
      members: game.members,
      result,
      memberSides: game.members.map((m) => m.color),
      regrade: false,
      importRunId: ctx.payload.importRunId ?? null,
      evalSource: evalSourceOf(hint !== null, searched),
      bank,
      weakness: this.weaknessPlan(
        game,
        replay!,
        {
          evals: arrays.evals,
          best: arrays.best,
          judgements: result.judgements,
          lines: result.lines,
          middlegamePly: result.division.middlegamePly,
          endgamePly: result.division.endgamePly,
        },
        (ply) => pass1Pv[ply],
      ),
    });

    await this.pauseAt("write");
    const batchMs0 = ctx.clock.now();
    const extensionRows = await this.span("write", () =>
      this.deps.store.finish({
        jobId: ctx.job.id,
        me: ctx.me,
        gameId: game.id,
        identity,
        arrays,
        lines: LinesV1.parse(result.lines),
        middlegamePly: result.division.middlegamePly,
        endgamePly: result.division.endgamePly,
        accuracy: result.accuracy,
        counts: result.counts,
        depthP50: medianDepth(searcher.stats.depths),
        measureReady: MEASURED_REASONS.has(ctx.payload.reason),
        members,
        opening: game.ecoCode ? null : openingOf(book, replay!.epds),
        comparisons: comparisons.filter((c) => c.ready || !this.inserted(c.userId, facts)),
        chessPositionId: game.legend?.chessPositionId ?? null,
        result: { plies: n, resumedFrom: resume.graded, pass2: searched, regrade: false },
        extensions: [...plan.statements, ...linesRefreshArm(game, linesCut), ...(accountHookEnabled(this.deps) ? afterAnalysis({ members: game.members, gameId: game.id, gameRef: game.ref, reason: ctx.payload.reason, waitedMs: ctx.clock.now() - ctx.job.createdAtMs, nowMs: ctx.clock.now() }) : [])],
      }),
    );
    reportCommitted(plan, extensionRows, { metrics: ctx.metrics, telemetry: ctx.telemetry, events: this.deps.events, batchMs: ctx.clock.now() - batchMs0 });
    ctx.heartbeat.noteWrite();
    ctx.evalCache?.flush();
    await this.weaknessAfterCommit(plan.ctx.weakness ?? null);
    await this.stream.drain();
    await this.announce(
      game,
      result,
      comparisons.some((c) => c.ready),
      this.bankByRef(bank, plan, extensionRows),
    );
    this.ready(game, result, { regrade: false, pass2: searched, pass1Ms, pass2Ms });
    return "done";
  }

  // ── pass 1 helpers ─────────────────────────────────────────────────────────────────────────────────────────
  /** Members whose facts row this run inserted at a checkpoint. */
  private readonly insertedFacts = new Set<string>();

  private inserted(userId: string, facts: readonly MemberFacts[]): boolean {
    return this.insertedFacts.has(userId) || facts.some((f) => f.userId === userId && f.stored);
  }

  /** Pass-1 grades of plies 0 … graded − 1 (what checkpoints store and frames carry); classifyGame streams. */
  private streamGrades(replay: Replay, arrays: AnalysisArrays, book: OpeningIndex, graded: number): number[] {
    const grades = classifyGame({
      replay,
      evals: arrays.evals.slice(0, graded + 1),
      second: arrays.second,
      best: arrays.best,
      isBook: (epd) => book.book.has(epd),
    });
    return gradeCodes(grades);
  }

  private async checkpoint(input: {
    game: LoadedGame;
    identity: AnalysisIdentity;
    arrays: AnalysisArrays;
    graded: number;
    newFacts: readonly MemberFacts[];
  }): Promise<void> {
    const { ctx } = this;
    const evalsLen = input.graded + 1;
    const priority = await this.deps.store.checkpoint({
      jobId: ctx.job.id,
      me: ctx.me,
      gameId: input.game.id,
      identity: input.identity,
      gradedPlies: input.graded,
      arrays: {
        evals: input.arrays.evals.slice(0, evalsLen),
        second: input.arrays.second.slice(0, evalsLen),
        best: input.arrays.best.slice(0, evalsLen),
        judgements: input.arrays.judgements.slice(0, input.graded),
      },
      newComparisons: input.newFacts.map((f) => ({ userId: f.userId, facts: f.facts, ready: false })),
      chessPositionId: input.game.legend?.chessPositionId ?? null,
    });
    for (const f of input.newFacts) this.insertedFacts.add(f.userId);
    this.lastCheckpoint = input.graded;
    ctx.heartbeat.noteWrite(priority);
    ctx.evalCache?.flush();
    this.stream?.noteCheckpoint(input.graded);
  }

  /** SIGTERM / lost: checkpoint what is new since the last checkpoint (stop only), then leave. */
  private async safePoint(input: {
    game: LoadedGame;
    identity: AnalysisIdentity;
    arrays: AnalysisArrays;
    replay: Replay;
    book: OpeningIndex;
    graded: number;
    newFacts: readonly MemberFacts[];
  }): Promise<void> {
    const { signal } = this.ctx;
    if (!signal.aborted) return;
    if (signal.reason !== "lost" && input.graded > this.lastCheckpoint) {
      input.arrays.judgements = this.streamGrades(input.replay, input.arrays, input.book, input.graded);
      await this.checkpoint({ ...input });
    }
    throw new JobAborted(String(signal.reason ?? "stopping"));
  }

  private async faultAt(graded: number): Promise<void> {
    const f = this.fault;
    if (f?.kind === "fail_at_ply" && graded >= f.ply) {
      throw new JobError("engine_failed", `test fault fail_at_ply:${f.ply}`);
    }
    if (f?.kind === "stall_at_ply" && graded === f.ply) {
      this.ctx.log.warn("test fault: stall", { ply: graded });
      this.ctx.heartbeat.suspend();
      await this.ctx.clock.sleep(STALL_HOLD_MS, this.ctx.signal);
      if (this.ctx.signal.aborted) throw new JobAborted(String(this.ctx.signal.reason ?? "stopping"));
      throw new JobError("worker_stalled", `test fault stall_at_ply:${f.ply}`);
    }
  }

  // ── pass 2 ─────────────────────────────────────────────────────────────────────────────────────────────────
  private async pass2(input: {
    game: LoadedGame;
    replay: Replay;
    positions: PositionPlan[];
    arrays: AnalysisArrays;
    pass1Arrays: AnalysisArrays;
    book: OpeningIndex;
    identity: AnalysisIdentity;
    divergence: { ply: number; gameUci: string; legendUci: string } | null;
    newFacts: readonly MemberFacts[];
    /** After planning (`at` 0) and after each deep search: `at` of the `of` planned searches. */
    onStep?: (at: number, of: number) => Promise<void>;
  }): Promise<{
    lines: Record<number, LineFacts>;
    searched: number;
    legendEvals: { game: number; legend: number } | null;
  }> {
    const { ctx } = this;
    const searcher = this.searcher!;
    const { replay, positions, arrays } = input;
    const n = replay.uci.length;
    const profile = ENGINE_PROFILE.pass2;
    const started = ctx.clock.now();
    const lines: Record<number, LineFacts> = {};
    const deep = new Map<number, PositionEval>();
    const legendPos = input.divergence
      ? legendPosition(positions[input.divergence.ply] as PositionPlan, input.divergence.legendUci, replay.epds)
      : null;
    const reserve = input.divergence && legendPos ? 2 : 0;
    const budget = profile.maxPositions - reserve;
    let searched = 0;
    const timeLeft = () => ctx.clock.now() - started < profile.maxSeconds * 1000;
    const search = async (pos: PositionPlan): Promise<PositionEval> => {
      await this.safePoint({ ...input, arrays: input.pass1Arrays, graded: n });
      const e = await searcher.evaluate(pos, profile, { pass1: false });
      if (pos.terminal === null) searched++;
      return e;
    };

    const grades = classifyGame({
      replay,
      evals: arrays.evals,
      second: arrays.second,
      best: arrays.best,
      isBook: (epd) => input.book.book.has(epd),
    });
    const hasBest = (ply: number) => decodeMove(arrays.best[ply] ?? 0) !== null;
    const candidates = pass2Candidates({
      grades,
      members: input.game.members.map((m) => m.color),
      startMover: replay.startMover,
      fens: replay.fens,
      uci: replay.uci,
      hasBest,
      reserve,
    });
    // The plan first (the same positions, in the same order, as searching candidate by candidate within the budget),
    // so the phase can report `at` of `of`; the time limit still stops the searches early.
    const plan: number[] = [];
    for (const ply of candidates) {
      const need = [ply, ply + 1].filter(
        (j) => j <= n && !plan.includes(j) && (positions[j] as PositionPlan).terminal === null,
      );
      if (plan.length + need.length > budget) continue;
      plan.push(...need);
    }
    const legendGamePly = input.divergence && legendPos ? input.divergence.ply + 1 : null;
    const of = plan.length + (legendGamePly === null ? 0 : (plan.includes(legendGamePly) ? 1 : 2));
    let at = 0;
    const step = async () => {
      await input.onStep?.(Math.min(at, of), of);
    };
    await step();
    for (const j of plan) {
      if (!timeLeft()) break;
      deep.set(j, await search(positions[j] as PositionPlan));
      at++;
      await step();
    }
    for (const [j, e] of deep) {
      arrays.evals[j] = e.eval;
      arrays.second[j] = e.second;
      arrays.best[j] = e.best;
      if (j < n && e.lines.length > 0 && e.lines[0]!.pv.length > 0) {
        const mover: Color = (positions[j] as PositionPlan).mover;
        lines[j] = {
          pv: e.lines[0]!.pv,
          accept: acceptMoves(
            e.lines.filter((l) => l.pv[0]).map((l) => ({ uci: l.pv[0] as string, eval: l.eval })),
            mover,
          ),
        };
      }
    }

    let legendEvals: { game: number; legend: number } | null = null;
    if (input.divergence && legendPos && timeLeft()) {
      const gamePos = positions[input.divergence.ply + 1] as PositionPlan;
      let g = deep.get(gamePos.index);
      if (!g) {
        g = await search(gamePos);
        at++;
        await step();
      }
      const l = await search(legendPos);
      at++;
      await step();
      legendEvals = { game: g.eval, legend: l.eval };
    }
    ctx.evalCache?.flush();
    return { lines, searched, legendEvals };
  }

  // ── texts and writes ───────────────────────────────────────────────────────────────────────────────────────
  private legendFor(m: GameMember, facts: readonly MemberFacts[], game: LoadedGame): AnalysisMember["legend"] {
    const f = facts.find((x) => x.userId === m.userId);
    return f ? { facts: f.facts, year: game.legend?.year ?? null } : null;
  }

  private memberWrites(game: LoadedGame, result: AnalysisResult): MemberWrite[] {
    return game.members.map((m) => {
      const review = result.reviews[m.color];
      if (!review) throw new JobError("internal", `no review was built for side ${m.color}`);
      const content = buildReviewContent(review);
      return {
        color: m.color,
        accuracy: result.accuracy[m.color],
        headline: content.headline,
        momentsCount: content.moments.length,
        counts: result.counts[m.color],
        phaseAccuracy: [...result.phaseAccuracy[m.color]],
        content,
      };
    });
  }

  private async skip(game: LoadedGame, reason: string): Promise<"done"> {
    const { ctx } = this;
    ctx.log.info("analysis skipped", { gameRef: this.gameRef, reason });
    await this.span("write", () => this.deps.store.skip({ jobId: ctx.job.id, me: ctx.me, gameId: game.id, reason }));
    const refs = game.members.map((m) => m.userRef);
    if (this.streams()) {
      for (const m of game.members) {
        const data = buildEvent("analysis:done", {
          gameRef: this.gameRef,
          analysisVersion: GRADING_VERSION,
          accuracy: null,
          momentsCount: 0,
          headline: null,
          coachLine: null,
          isClean: false,
          bank: null,
          bankAdded: null,
          bankDue: null,
        });
        await ctx.emitter.emit("analysis:done", data, [m.userRef], {
          dedupeKey: analysisDoneDedupeKey(game.id, GRADING_VERSION, m.color),
        });
      }
      await ctx.emitter.emit("games:changed", buildEvent("games:changed", { gameRef: this.gameRef }), refs);
    } else {
      this.deps.batch.add(refs, this.gameRef, "done");
      await this.deps.batch.flushDue();
    }
    return "done";
  }

  private async regrade(game: LoadedGame, replay: Replay): Promise<"done"> {
    const { ctx } = this;
    const stored = game.analysis!;
    const book = await this.deps.book.get();
    const facts = memberFacts({
      legend: game.legend,
      comparisons: game.comparisons,
      members: game.members,
      startFen: game.startingFen,
      startPly: game.startPly,
      moves: replay.uci,
    });
    const result = await this.span("classify", async () =>
      regradeAnalysis({
        stored: {
          version: stored.version,
          engine: stored.engine,
          evals: stored.evals,
          second: stored.second,
          best: stored.best,
          judgements: stored.judgements,
          lines: stored.lines,
        },
        game: { startFen: game.startingFen, startPly: game.startPly, moves: replay.uci },
        members: game.members.map((m) => ({
          side: m.color,
          result: memberResult(m),
          end: m.result === "LOSS" ? cleanLossEndOf(game.endMethod) : null,
          legend: this.legendFor(m, facts, game),
        })),
        isBook: (epd) => book.book.has(epd),
      }),
    );
    const members = await this.span("text", async () => this.memberWrites(game, result));
    // FIX-2 (D-P6-FIX2-8): with an engine at hand (the engine lane always has one), a regrade gives every member error
    // its full pass-1 line and refutation, as a fresh analysis does, so a regrade (P3's sweep, or the one P6 arms for a
    // row healed or backfilled from stored data alone) tags like the J5 band. Without one it tags from stored data.
    // FIX-3 (D-P6-FIX3-9): isolated as in a fresh analysis (budget, a failed search = no line + a lines refresh armed):
    // a weakness search never fails or slows a regrade past the budget.
    const regradePv: Array<readonly string[] | undefined> = [];
    let linesCut: LinesCut = null;
    if (this.deps.weakness?.settings.enabled && ctx.engine) {
      const searcher = new Searcher({ engine: ctx.engine, cache: ctx.evalCache, lag: ctx.lag, signal: ctx.signal, fromInitial: fromInitialPosition(replay) });
      linesCut = (await this.weaknessLines(memberSides(game), replay, planPositions(replay), result, stored.best, regradePv, searcher)).cut;
    }
    const plan = planExtensions(this.extensions, {
      gameId: game.id,
      gameRef: game.ref,
      startPly: game.startPly,
      moves: replay.uci,
      members: game.members,
      result,
      memberSides: game.members.map((m) => m.color),
      regrade: true,
      bankReextract: this.deps.bank?.enabled === true,
      analysisVersion: result.version,
      weakness: this.weaknessPlan(
        game,
        replay,
        {
          evals: stored.evals,
          best: stored.best,
          judgements: result.judgements,
          lines: result.lines,
          middlegamePly: result.division.middlegamePly,
          endgamePly: result.division.endgamePly,
        },
        (ply) => regradePv[ply],
      ),
    });
    await this.pauseAt("write");
    const batchMs0 = ctx.clock.now();
    const extensionRows = await this.span("write", () =>
      this.deps.store.finish({
        jobId: ctx.job.id,
        me: ctx.me,
        gameId: game.id,
        identity: {
          version: result.version,
          engine: stored.engine,
          nodesPass1: stored.nodesPass1,
          nodesPass2: stored.nodesPass2,
          totalPlies: result.totalPlies,
        },
        arrays: { evals: stored.evals, second: stored.second, best: stored.best, judgements: result.judgements },
        lines: LinesV1.parse(result.lines),
        middlegamePly: result.division.middlegamePly,
        endgamePly: result.division.endgamePly,
        accuracy: result.accuracy,
        counts: result.counts,
        depthP50: stored.depthP50,
        measureReady: false,
        members,
        opening: game.ecoCode ? null : openingOf(book, replay.epds),
        comparisons: facts.filter((f) => !f.stored).map((f) => ({ userId: f.userId, facts: f.facts, ready: false })),
        chessPositionId: game.legend?.chessPositionId ?? null,
        result: {
          plies: result.totalPlies,
          regrade: true,
          changedPlies: result.changedPlies.length,
          fromVersion: stored.version,
        },
        extensions: [...plan.statements, ...linesRefreshArm(game, linesCut)],
      }),
    );
    reportCommitted(plan, extensionRows, { metrics: ctx.metrics, telemetry: ctx.telemetry, events: this.deps.events, batchMs: ctx.clock.now() - batchMs0 });
    ctx.heartbeat.noteWrite();
    await this.weaknessAfterCommit(plan.ctx.weakness ?? null);
    // A regrade runs no engine, so it does not extract inline (the puzzle lines would lose their extension): its batch
    // queued one EXTRACT_MISTAKES job per member side (p05-bank, FIX-1), which follows the new key moments. The bank
    // fields are unknown here and the client reads A2.
    await this.announce(game, result, false, null);
    this.ready(game, result, { regrade: true, pass2: 0, pass1Ms: 0, pass2Ms: 0 });
    return "done";
  }

  /**
   * The done events: per game for band ≥ 80 or a watched game, else the member's `analysis:batch`. P5: each member's
   * `bankAdded` / `bankDue` from the batch's own rows (`bank`), null when unknown.
   */
  private async announce(game: LoadedGame, result: AnalysisResult, compareReady: boolean, bank: BankByRef): Promise<void> {
    const { ctx } = this;
    const refs = game.members.map((m) => m.userRef);
    if (!this.streams()) {
      const emits = new Map<string, BankEmit>();
      for (const ref of refs) {
        const o = bank?.get(ref);
        emits.set(ref, { added: o ? o.bankAdded.count : null, due: o ? o.bankDue : null });
      }
      this.deps.batch.add(refs, this.gameRef, "done", emits);
      await this.deps.batch.flushDue();
      return;
    }
    for (const m of game.members) {
      const review = result.reviews[m.color];
      const accuracy = result.accuracy[m.color];
      const data = buildEvent("analysis:done", {
        gameRef: this.gameRef,
        analysisVersion: GRADING_VERSION,
        accuracy: accuracy === null ? null : Math.max(0, Math.min(100, Math.round(accuracy))),
        momentsCount: review?.moments.length ?? 0,
        headline: review?.headline ?? null,
        coachLine: review?.coachLine?.t ?? null,
        isClean: review?.isClean ?? false,
        bank: null,
        bankAdded: bank?.get(m.userRef)?.bankAdded ?? null,
        bankDue: bank?.get(m.userRef)?.bankDue ?? null,
      });
      await ctx.emitter.emit("analysis:done", data, [m.userRef], {
        dedupeKey: analysisDoneDedupeKey(game.id, GRADING_VERSION, m.color),
      });
    }
    await ctx.emitter.emit("games:changed", buildEvent("games:changed", { gameRef: this.gameRef }), refs);
    if (compareReady)
      await ctx.emitter.emit(
        "compare:ready",
        buildEvent("compare:ready", { gameRef: this.gameRef, status: "ready" }),
        refs,
      );
  }

  // ── P6 ─────────────────────────────────────────────────────────────────────────────────────────────────────
  /**
   * FIX-2 (docs/decisions.md D-P6-FIX2-8): a `weakness_lines` job (armed by the recompute's heal or B-W1 for a game
   * whose inputs were computed from stored data alone). Reads the FINISHED analysis (the heal's read), searches every
   * member error's pass-1 line and the position after it (`weaknessLines`), recomputes the members' five input columns
   * and writes them in ONE guarded batch with the `analysis` trigger (READY members) and the job DONE. The game's
   * analysis status, its review and its analysis job are never touched; an unfinished analysis writes the inputs
   * itself (skipped), and so does a worker with the weakness jobs off.
   */
  private async linesRefresh(): Promise<"done"> {
    const { ctx } = this;
    const settings = this.deps.weakness?.settings;
    const finish = async (statements: Statement[], result: Record<string, unknown>) => {
      await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), ...statements, doneStatement(ctx.job.id, ctx.me, result)]);
      ctx.heartbeat.noteWrite();
      return "done" as const;
    };
    if (!settings?.enabled) {
      // FIX-3 (D-P6-FIX3-10): the kill switch pauses the refresh instead of ending it: the row waits (QUEUED, a day
      // later, the attempt not counted) and runs once the switch is back on; a DONE "disabled" row was lost for good.
      const token = rescheduleToken(ctx.me, ctx.job.id, ctx.job.attempts);
      await ctx.db.batch([
        lockGuardStatement(ctx.job.id, ctx.me),
        rescheduleStatement({ jobId: ctx.job.id, me: ctx.me, runAt: new Date(ctx.clock.now() + LINES_PAUSED_SEC * 1000), priority: ctx.job.priority, payload: ctx.payload, token }),
      ]);
      ctx.heartbeat.noteWrite();
      ctx.log.info("weakness lines refresh paused: the weakness jobs are off", { gameRef: this.gameRef });
      return "done";
    }
    if (!ctx.engine) return finish([], { skipped: "no_engine" });
    const [row] = await ctx.db.query(healReadStatement([ctx.payload.gameId], 1));
    const members = await ctx.db.query(linesMembersStatement(ctx.payload.gameId));
    if (!row || members.length === 0) return finish([], { skipped: "not_analysed" });
    const moves = typeof row.moves === "string" ? row.moves.trim().split(/\s+/).filter(Boolean) : [];
    let replay: Replay;
    try {
      replay = replayUci(String(row.startingFen), moves);
    } catch {
      return finish([], { skipped: "unreplayable" });
    }
    const numbers = (v: unknown): number[] => (Array.isArray(v) ? v.map((x) => Number(x)) : []);
    const analysis = {
      evals: numbers(row.evals),
      best: numbers(row.best),
      judgements: numbers(row.judgements),
      lines: row.lines && typeof row.lines === "object" ? (row.lines as Record<string, { pv: string }>) : null,
      middlegamePly: row.middlegamePly === null ? null : Number(row.middlegamePly),
      endgamePly: row.endgamePly === null ? null : Number(row.endgamePly),
    };
    const sides = new Set(members.map((m) => m.color as Color));
    const searcher = new Searcher({ engine: ctx.engine, cache: ctx.evalCache, lag: ctx.lag, signal: ctx.signal, fromInitial: fromInitialPosition(replay) });
    const pv: Array<readonly string[] | undefined> = [];
    const lines = (analysis.lines ?? {}) as unknown as AnalysisResult["lines"];
    const { searched, cut } = await this.weaknessLines(sides, replay, planPositions(replay), { judgements: analysis.judgements, lines }, analysis.best, pv, searcher);
    // FIX-3: a failed search fails this refresh (retried with back-off; never the game's analysis: queue/outcome.ts
    // NOT_LINES_REFRESH); a budget cut writes what was searched (the rest tagged from stored data) and ends.
    if (cut === "engine") throw new JobError("engine_failed", "a weakness lines search failed");
    const rows: SideInputsRow[] = [];
    for (const m of members) {
      const out = sideInputsOf(
        ctx.payload.gameId,
        {
          startingFen: String(row.startingFen),
          startPly: Number(row.startPly ?? 0),
          moves: replay.uci,
          moveClocksMs: numbers(row.moveClocksMs),
          initialTimeSeconds: row.initialTimeSeconds === null ? null : Number(row.initialTimeSeconds),
          timeClass: typeof row.timeClass === "string" ? row.timeClass : null,
        },
        analysis,
        { color: m.color as Color, result: (m.result as "WIN" | "LOSS" | "DRAW" | "ABORTED" | null) ?? null },
        { replay, pass1Pv: (ply) => pv[ply], onError: (error) => ctx.log.warn("weakness lines: a side could not be computed", { gameRef: this.gameRef, error }) },
      );
      if (out) rows.push(out);
    }
    const trigger = analysisTriggerStatement(
      members.map((m) => String(m.userId)),
      settings,
    );
    ctx.telemetry.metric("count", "worker.weakness.lines_refreshed", rows.length);
    return finish(
      [linesAnalysisGuardStatement(ctx.payload.gameId, row), ...(rows.length ? [sideInputsUpdateStatement(rows)] : []), ...(trigger ? [trigger] : [])],
      { linesRefreshed: rows.length, searched, ...(cut ? { cut } : {}) },
    ).catch(async (error: unknown) => {
      // The game's analysis was redone or regraded after this job read it: its own write holds the current inputs.
      if (!isInputsChanged(error)) throw error;
      return finish([], { skipped: "analysis_changed" });
    });
  }

  /** The weakness input columns and the in-scope members of this game (weakness/analysis.ts), or null when off. */
  private weaknessPlan(
    game: LoadedGame,
    replay: Replay,
    analysis: Parameters<typeof weaknessBatchPlan>[0]["analysis"],
    pass1Pv?: (ply: number) => readonly string[] | undefined,
  ): WeaknessBatchPlan | null {
    const deps = this.deps.weakness;
    if (!deps?.settings.enabled) return null;
    return weaknessBatchPlan({
      game,
      replay,
      analysis,
      settings: deps.settings,
      now: new Date(this.ctx.clock.now()),
      ...(pass1Pv ? { pass1Pv } : {}),
      onError: (error) => {
        this.ctx.log.warn("weakness inputs could not be computed for a side (left at 0, healed later)", { gameRef: this.gameRef, error });
        this.ctx.telemetry.metric("count", "worker.weakness.inputs_failed", 1);
      },
    });
  }

  /**
   * FIX-1 (the member/band tagging bias): every MISTAKE, BLUNDER and MISS of a member side needs a full line for the
   * theme tagger, as the J5 baseline has for every error. Pass 2 stores lines for the review's moments only, and pass
   * 1 kept its PVs in `pass1Pv`; the plies with neither (a resumed run's earlier plies, an eval-hinted import that
   * skipped pass 1) get one pass-1 search here (cached positions cost nothing). Mutates `pass1Pv`.
   *
   * FIX-3 (D-P6-FIX3-9): these searches serve the weakness inputs only, so they are isolated from the job they run in:
   * no new search starts once WEAKNESS_LINES_BUDGET_MS of this machine's time is spent (`cut: "budget"`; at most the
   * one search in flight, itself bounded by the engine pool's timeout and single retry, runs past it), and a failed
   * search ends them (`cut: "engine"`) instead of failing the analysis or regrade: its error ply keeps "no line" (tagged
   * from stored data, as a heal does) and the caller arms a `weakness_lines` refresh of the game. Only a stop or a lost
   * job (the job's own signal) still propagates.
   */
  private async weaknessLines(
    sides: ReadonlySet<Color>,
    replay: Replay,
    positions: readonly PositionPlan[],
    result: Pick<AnalysisResult, "judgements" | "lines">,
    best: readonly number[],
    pass1Pv: Array<readonly string[] | undefined>,
    searcher: Searcher,
  ): Promise<{ searched: number; cut: LinesCut }> {
    const lines = result.lines as Record<string, { pv?: string } | undefined>;
    const budgetMs = this.deps.weakness?.settings.linesBudgetMs ?? WEAKNESS_LINES_BUDGET_MS;
    // The machine's own elapsed time (never the job clock: a FakeClock in tests does not move while the engine runs).
    const t0 = performance.now();
    let searched = 0;
    let cut: LinesCut = null;
    const search = async (ply: number): Promise<void> => {
      if (cut) return;
      const pos = positions[ply] as PositionPlan | undefined;
      if (!pos || pos.terminal !== null) return;
      if (performance.now() - t0 >= budgetMs) {
        cut = "budget";
        return;
      }
      try {
        const e = await searcher.evaluate(pos, ENGINE_PROFILE.pass1, { pass1: false });
        pass1Pv[ply] = e.lines[0]?.pv;
        searched += 1;
      } catch (error) {
        if (this.ctx.signal.aborted) throw error;
        cut = "engine";
        this.ctx.log.warn("weakness lines: a search failed (no line; a weakness_lines refresh is armed)", { gameRef: this.gameRef, error });
      }
    };
    for (let i = 0; i < replay.uci.length; i++) {
      if (!sides.has(moverAt(i, replay.startMover))) continue;
      if (errorJudgementOf(result.judgements[i] ?? 0) === null) continue;
      if (!lines[String(i)]?.pv && pass1Pv[i] === undefined) await search(i);
      // FIX-2 (D-P6-FIX2-4): the opponent's best reply to the error (the refutation rc:missedThreat and
      // rc:pawnStructure read), as J5 searches position i + 1 for the band: an eval-hinted import knows no best move
      // past position 0, so without this its members could never show "Missed threats".
      const next = i + 1;
      if (!lines[String(next)]?.pv && decodeMove(best[next] ?? 0) === null && pass1Pv[next] === undefined) await search(next);
    }
    if (searched > 0) this.ctx.telemetry.metric("count", "worker.weakness.line_searches", searched);
    if (cut) this.ctx.telemetry.metric("count", "worker.weakness.lines_cut", 1, { why: cut });
    return { searched, cut };
  }

  /**
   * After the commit (§7.4.4): a member whose scope holds this game and who has no READY profile gets a progress frame
   * (and `first_build` at 5, 10, 15, 20+); the I/O lane is told when the batch armed an `analysis` recompute.
   */
  private async weaknessAfterCommit(plan: WeaknessBatchPlan | null): Promise<void> {
    const deps = this.deps.weakness;
    if (!deps || !plan || plan.inScope.length === 0) return;
    this.ctx.wakeIo?.(this.ctx.clock.now() + plan.settings.debounceSec * 1000);
    for (const userId of plan.inScope) {
      const userRef = this.loadedMembers.find((m) => m.userId === userId)?.userRef;
      if (userRef) await deps.progress.maybeEmit({ userId, userRef }, "analysis");
    }
  }

  // ── P5 J1 ──────────────────────────────────────────────────────────────────────────────────────────────────
  /** The Mistake Bank rows of this game (phase-05 plan §7.6 J1), or null when J1 is off. */
  private async extractBank(
    game: LoadedGame,
    replay: Replay,
    arrays: AnalysisArrays,
    result: AnalysisResult,
    searcher: Searcher,
  ): Promise<BankPlan | null> {
    const settings = this.deps.bank;
    if (!settings?.enabled || game.members.length === 0) return null;
    const { ctx } = this;
    const lines = lineSearchers(searcher, settings.lineNodes, ctx.signal);
    const reason = ctx.payload.reason;
    const source: ExtractSource =
      ctx.payload.importRunId || reason === "import" ? "import" : reason === "backfill" ? "backfill" : "live";
    const moments: Partial<Record<Color, number[]>> = {};
    for (const m of game.members) moments[m.color] = (result.reviews[m.color]?.moments ?? []).map((x) => x.ply);
    return buildBankPlan(
      {
        gameId: game.id,
        startPly: game.startPly,
        replay,
        evals: arrays.evals,
        second: arrays.second,
        best: arrays.best,
        judgements: result.judgements,
        lines: result.lines,
        division: result.division,
        moments,
        members: game.members,
        completedAtMs: game.completedAtMs,
        timeClass: game.timeClass ?? null,
        ecoCode: game.ecoCode,
        colorUnknown: game.colorUnknown === true,
        moveClocksMs: game.moveClocksMs ?? [],
        initialTimeSeconds: game.initialTimeSeconds ?? null,
        now: new Date(ctx.clock.now()),
      },
      {
        search: lines.search,
        reply: lines.reply,
        onLineError: (error) => {
          ctx.log.warn("bank line extension failed: the puzzle keeps its first move", { gameRef: this.gameRef, error });
          ctx.telemetry.metric("count", "worker.extract.line_failed", 1);
        },
      },
      { source, clockMs: () => ctx.clock.now() },
    );
  }

  /** The P5 emit values from the batch's rows (null after a lost response or with J1 off). */
  private bankByRef(bank: BankPlan | null, plan: ExtensionPlan, rows: Awaited<ReturnType<AnalysisStore["finish"]>>): BankByRef {
    if (!bank || !rows) return null;
    const mine = extensionRowsOf(plan, "p05-bank", rows);
    return mine ? bankOutcome(bank, mine) : null;
  }

  // ── telemetry ──────────────────────────────────────────────────────────────────────────────────────────────
  private started(game: LoadedGame, resumedFrom: number): void {
    const { ctx } = this;
    const job = ctx.job;
    const waitMs = clampMs(job.claimedAtMs - Math.max(job.runAtMs, job.createdAtMs));
    const band = bandOf(job.priority);
    ctx.telemetry.metric("distribution", "worker.queue.wait_ms", waitMs, { kind: "ANALYZE_GAME", band });
    const who = game.members[0]?.userRef;
    if (who) {
      this.deps.events.capture("analysis_started", who, {
        wait_ms: waitMs,
        attempt: Math.max(1, Math.min(10, job.attempts)),
        resumed_from_ply: Math.min(resumedFrom, 1_200),
        priority: Math.max(0, Math.min(100, job.priority)),
        band,
      });
    }
  }

  private ready(
    game: LoadedGame,
    result: AnalysisResult,
    run: { regrade: boolean; pass2: number; pass1Ms: number; pass2Ms: number },
  ): void {
    const { ctx } = this;
    const now = ctx.clock.now();
    const band = bandOf(ctx.job.priority);
    const durationMs = clampMs(now - this.startedMs);
    const measured = !run.regrade && MEASURED_REASONS.has(ctx.payload.reason) && game.completedAtMs !== null;
    const fromGameEnd = measured ? clampMs(now - (game.completedAtMs as number)) : null;
    const stats = this.searcher?.stats;
    // fix-r27: `outcome` as on the runner's generic sample, which this kind's finished run does not send a second time.
    ctx.telemetry.metric("distribution", "worker.job.duration_ms", durationMs, { kind: "ANALYZE_GAME", pass: "total", outcome: "done" });
    if (!run.regrade) this.deps.weakness?.progress.noteAnalysisMs(durationMs);
    if (!run.regrade) {
      ctx.telemetry.metric("distribution", "worker.job.duration_ms", clampMs(run.pass1Ms), {
        kind: "ANALYZE_GAME",
        pass: "pass1",
      });
      ctx.telemetry.metric("distribution", "worker.job.duration_ms", clampMs(run.pass2Ms), {
        kind: "ANALYZE_GAME",
        pass: "pass2",
      });
    }
    if (fromGameEnd !== null) ctx.telemetry.metric("distribution", "worker.review_ready_ms", fromGameEnd, { band });
    const firstFrame = this.stream?.firstFrameAtMs;
    if (firstFrame !== null && firstFrame !== undefined) {
      ctx.telemetry.metric("distribution", "worker.first_progress_ms", clampMs(firstFrame - this.startedMs), { band });
    }
    if (stats) {
      if (stats.hitsMemory) ctx.telemetry.metric("count", "worker.cache.hit", stats.hitsMemory, { tier: "memory" });
      if (stats.hitsDisk) ctx.telemetry.metric("count", "worker.cache.hit", stats.hitsDisk, { tier: "disk" });
      if (stats.engineMs > 0)
        ctx.telemetry.metric("gauge", "worker.engine.nps", Math.round((stats.nodes / stats.engineMs) * 1000));
      ctx.telemetry.metric("distribution", "worker.lag_pause_ms", clampMs(stats.lagPauseMs));
    }
    const side = (c: Color) => (game.members.some((m) => m.color === c) ? result.reviews[c] : undefined);
    const who = game.members[0]?.userRef;
    if (who) {
      this.deps.events.capture("analysis_ready", who, {
        ms_from_game_end: fromGameEnd,
        plies: Math.min(result.totalPlies, 1_200),
        nodes_total: stats?.nodes ?? 0,
        cache_hit_ratio: this.searcher ? Math.round(this.searcher.cacheHitRatio() * 1000) / 1000 : 0,
        duration_ms: durationMs,
        pass2_positions: Math.min(run.pass2, 100),
        moments_w: side("w")?.moments.length ?? 0,
        moments_b: side("b")?.moments.length ?? 0,
        clean_w: side("w")?.isClean ?? false,
        clean_b: side("b")?.isClean ?? false,
        regrade: run.regrade,
      });
      const before = previousFailure(game.jobLastError);
      if (before && ctx.job.attempts > 1) {
        this.deps.events.capture("analysis_retry_succeeded", who, {
          code: before,
          attempt: Math.min(10, ctx.job.attempts),
        });
      }
    }
    ctx.log.info("analysis done", { gameRef: this.gameRef, ms: durationMs, regrade: run.regrade, pass2: run.pass2 });
  }
}
