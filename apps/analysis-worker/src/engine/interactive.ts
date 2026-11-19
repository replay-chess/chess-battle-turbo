// The interactive engine lane (phase-07 plan §7.7, §9.8, task E1): the coach's `analyse_position` / `play_moves`
// tools and the what-if pre-run search on a DEDICATED Stockfish process, never the batch analysis engine (pool.ts):
//
//   - its own process (`Threads=1`, `Hash=64`, normal priority: the batch engine runs at nice 19 inside the cpu.idle
//     slice, so an interactive search takes the CPU first), started lazily on the first request and exited after
//     ENGINE_INTERACTIVE_IDLE_MS without one (default 10 min), so an idle worker holds no second process;
//   - one search at a time, at most ENGINE_QUEUE_MAX waiting behind it; a full queue, or a wait over
//     ENGINE_QUEUE_WAIT_MS, answers `busy` (503) at once rather than piling up behind a slow search;
//   - a search over ENGINE_SEARCH_TIMEOUT_MS answers `timeout` (504) and kills the process (its state is unknown); the
//     next request starts a fresh one;
//   - P3's eval cache first, keyed by (EPD, multipv) with `nodes ≥ requested` (any stored search at least as deep and
//     with at least as many lines answers), written back after a search. Every search starts from `ucinewgame` like
//     the pipeline's (search.ts), so a cached row equals a fresh search of the same budget whichever lane wrote it.
//     The cache is bypassed when the searched EPD occurred earlier in the request's own moves (a repetition) or the
//     half-move clock is ≥ 90 (the 50-move rule), as the pipeline does (`cacheEligible`).
//
// Legality is decided here with chess.js before anything reaches the engine: an invalid FEN, a position whose side to
// move has no legal move (mate, stalemate: nothing to search) → `illegal_position`; a move of `moves` that is not legal
// where it is played → `illegal_moves` with its index. Scores leave as White's view in the stored encoding
// (`fromEngineScore`: cp clamped ±9999, mate as a move count), the same numbers a cache hit returns.
import { Chess, validateFen } from "chess.js";
import { decodeEval, fromEngineScore, NO_SECOND, type Color } from "@repo/chess-analysis/codec";
import { epd as epdOf } from "@repo/chess-analysis/epd";
import { ENGINE_PROFILE } from "@repo/chess-analysis/version";
import {
  ENGINE_INTERACTIVE_IDLE_MS_DEFAULT,
  ENGINE_MULTIPV_MAX,
  ENGINE_NODES_DEFAULT,
  ENGINE_NODES_MAX,
  ENGINE_PV_MAX,
  ENGINE_QUEUE_MAX,
  ENGINE_QUEUE_WAIT_MS,
  ENGINE_SEARCH_TIMEOUT_MS,
  type EngineAnalyseError,
  type EngineAnalyseResponse,
  type EngineLineResult,
} from "@repo/contracts/internal/engine";
import { HALFMOVE_BYPASS, type CachedEval, type CachedLine, type EvalCache } from "../cache/evalcache";
import type { WorkerEnv } from "../config/env";
import type { Logger } from "../obs/log";
import type { Clock, TimerHandle } from "../scheduler/clock";
import { FakeEngine } from "./fake";
import { engineBuildId } from "./index";
import type { Engine, SearchResult } from "./types";
import { UciEngine } from "./uci";

/** §7.7 "Lane": the interactive process's options (the frozen sf18-v1 threads and hash, at normal priority). */
export const INTERACTIVE_THREADS = 1;
export const INTERACTIVE_HASH_MB = 64;

/**
 * The interactive process: the same binary as the batch engine (so cache rows are interchangeable), Threads=1, Hash=64,
 * NOT niced (the batch engine is, so an interactive search takes the CPU first). ENGINE=fake (APP_ENV=test) → FakeEngine.
 * Its own `go` timeout is a backstop above ENGINE_SEARCH_TIMEOUT_MS: the lane's deadline answers 504 first.
 */
export function interactiveEngineFactory(env: Pick<WorkerEnv, "engine">, log: Logger): () => Engine {
  if (env.engine.kind === "fake") return () => new FakeEngine();
  const buildId = engineBuildId(env.engine.path);
  return () =>
    new UciEngine({
      path: env.engine.path,
      threads: INTERACTIVE_THREADS,
      hashMb: INTERACTIVE_HASH_MB,
      buildId,
      nice: false,
      goTimeoutMs: ENGINE_SEARCH_TIMEOUT_MS * 2,
      log: log.child({ component: "engine-interactive" }),
    });
}

export interface InteractiveRequest {
  fen: string;
  moves: readonly string[];
  multipv: number;
  nodes: number;
  reqId: string;
}

export type InteractiveOutcome =
  | { status: 200; body: EngineAnalyseResponse }
  | { status: 422 | 503 | 504 | 500; body: EngineAnalyseError };

export type InteractiveState = "idle" | "starting" | "ready" | "failed";

export interface InteractiveEngineOptions {
  /** A new engine process (boot: UciEngine Threads=1 Hash=64 without nice; tests: FakeEngine or a slow fake). */
  factory: () => Engine;
  /** The eval cache shared with the batch lane (null with EVAL_CACHE=off). */
  cache: EvalCache | null;
  /** The engine build id the cache rows are keyed by (the batch pool's `buildId`: the same binary). */
  cacheEngine: () => string;
  clock: Clock;
  log: Logger;
  idleMs?: number;
  searchTimeoutMs?: number;
  queueMax?: number;
  queueWaitMs?: number;
  /** Budgets this deployment searches at besides the standard ones (ENGINE_INTERACTIVE_NODES_DEFAULT / _MAX). */
  cacheBudgets?: readonly number[];
  /** Counters for /internal/metrics-style logging and the tests. */
  onSearch?(info: { ms: number; cached: boolean; nodes: number }): void;
}

/** A position, after `moves`, that can be searched; or the 422 that says why not. */
export type Prepared =
  | { ok: true; fen: string; epd: string; sideToMove: Color; repeated: boolean; halfmove: number; legalMoves: number }
  | { ok: false; error: "illegal_position" }
  | { ok: false; error: "illegal_moves"; at: number };

/** chess.js legality of the request (pure). */
export function prepare(fen: string, moves: readonly string[]): Prepared {
  if (!validateFen(fen).ok) return { ok: false, error: "illegal_position" };
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return { ok: false, error: "illegal_position" };
  }
  const seen = [epdOf(chess.fen())];
  for (let i = 0; i < moves.length; i++) {
    const uci = moves[i]!;
    try {
      chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci.length > 4 ? { promotion: uci[4] } : {}) });
    } catch {
      return { ok: false, error: "illegal_moves", at: i };
    }
    seen.push(epdOf(chess.fen()));
  }
  const legalMoves = chess.moves().length;
  if (legalMoves === 0) return { ok: false, error: "illegal_position" };
  const final = chess.fen();
  const epd = epdOf(final);
  const halfmove = Number(final.split(" ")[4] ?? "0");
  return {
    ok: true,
    fen: final,
    epd,
    sideToMove: chess.turn(),
    repeated: seen.slice(0, -1).includes(epd),
    halfmove: Number.isFinite(halfmove) ? halfmove : 0,
    legalMoves,
  };
}

/** A stored eval (White POV) → the wire's `{cp, mate}` (exactly one set; mate > 0 = White mates). */
export function wireScore(stored: number): Pick<EngineLineResult, "cp" | "mate"> {
  const d = decodeEval(stored);
  if (d.kind === "cp") return { cp: d.cp, mate: null };
  return { cp: null, mate: d.winner === "w" ? d.moves : -d.moves };
}

/**
 * The (nodes, multipv) cache keys that may answer a request: the requested budget and every deeper budget a lane
 * writes (the interactive maximum, the pipeline's pass 1 and pass 2), each with as many lines as asked or more.
 */
export function cacheCandidates(nodes: number, multipv: number, extraNodes: readonly number[] = []): { nodes: number; multipv: number }[] {
  const budgets = new Set<number>([
    nodes,
    ENGINE_NODES_DEFAULT,
    ENGINE_NODES_MAX,
    ENGINE_PROFILE.pass1.nodes,
    ENGINE_PROFILE.pass2.nodes,
    ...extraNodes,
  ]);
  const out: { nodes: number; multipv: number }[] = [];
  for (const n of [...budgets].filter((b) => b >= nodes).sort((a, b) => a - b)) {
    for (let m = multipv; m <= ENGINE_MULTIPV_MAX; m++) out.push({ nodes: n, multipv: m });
  }
  return out;
}

/** The response lines of a cached search (the first `multipv`); null when the row holds too few usable lines. */
export function linesFromCache(hit: CachedEval, multipv: number): EngineLineResult[] | null {
  const raw: CachedLine[] = hit.lines && hit.lines.length > 0 ? hit.lines : hit.best ? [{ eval: hit.eval, pv: [hit.best] }] : [];
  const lines = raw
    .slice(0, multipv)
    .filter((l) => l.pv.length > 0)
    .map((l) => ({ ...wireScore(l.eval), pvUci: l.pv.slice(0, ENGINE_PV_MAX) }));
  return lines.length === multipv ? lines : null;
}

/** An engine result for a position with `sideToMove` to move → the cached value (White POV, stored encoding). */
export function cachedFromSearch(sideToMove: Color, result: SearchResult): CachedEval | null {
  const lines = [...result.lines].sort((a, b) => a.multipv - b.multipv).filter((l) => l.pv.length > 0);
  const first = lines[0];
  if (!first) return null;
  const evals = lines.map((l) => fromEngineScore(l.score, sideToMove));
  return {
    eval: evals[0]!,
    second: evals[1] ?? NO_SECOND,
    best: result.bestmove ?? first.pv[0] ?? null,
    depth: first.depth,
    lines: lines.map((l, i) => ({ eval: evals[i]!, pv: l.pv })),
  };
}

class Waiter {
  constructor(
    readonly run: () => void,
    readonly reject: (error: Busy) => void,
    public timer: TimerHandle | null,
  ) {}
}

class Busy extends Error {
  constructor() {
    super("the interactive engine is busy");
    this.name = "Busy";
  }
}

class SearchTimeout extends Error {
  constructor(ms: number) {
    super(`no result within ${ms} ms`);
    this.name = "SearchTimeout";
  }
}

export class InteractiveEngine {
  private engine: Engine | null = null;
  private starting: Promise<Engine> | null = null;
  private running = false;
  private readonly queue: Waiter[] = [];
  private idleTimer: TimerHandle | null = null;
  private stopped = false;
  private _state: InteractiveState = "idle";
  /** Processes started (tests: lazy start, idle exit, the restart after a timeout). */
  starts = 0;
  searches = 0;
  cacheHits = 0;
  private readonly idleMs: number;
  private readonly searchTimeoutMs: number;
  private readonly queueMax: number;
  private readonly queueWaitMs: number;

  constructor(private readonly opts: InteractiveEngineOptions) {
    this.idleMs = opts.idleMs ?? ENGINE_INTERACTIVE_IDLE_MS_DEFAULT;
    this.searchTimeoutMs = opts.searchTimeoutMs ?? ENGINE_SEARCH_TIMEOUT_MS;
    this.queueMax = opts.queueMax ?? ENGINE_QUEUE_MAX;
    this.queueWaitMs = opts.queueWaitMs ?? ENGINE_QUEUE_WAIT_MS;
  }

  get state(): InteractiveState {
    return this._state;
  }

  /** Searches waiting behind the running one. */
  get waiting(): number {
    return this.queue.length;
  }

  /** One request: legality, cache, the engine (queued), the cache write. Never throws. */
  async analyse(req: InteractiveRequest): Promise<InteractiveOutcome> {
    const started = this.opts.clock.now();
    const pos = prepare(req.fen, req.moves);
    if (!pos.ok) {
      return pos.error === "illegal_moves"
        ? { status: 422, body: { error: "illegal_moves", at: pos.at } }
        : { status: 422, body: { error: "illegal_position" } };
    }
    const multipv = Math.min(req.multipv, pos.legalMoves, ENGINE_MULTIPV_MAX);
    const cacheable = this.opts.cache !== null && !pos.repeated && pos.halfmove < HALFMOVE_BYPASS;
    if (cacheable) {
      const hit = this.fromCache(pos.epd, req.nodes, multipv);
      if (hit) {
        this.cacheHits++;
        const ms = Math.max(0, Math.round(this.opts.clock.now() - started));
        this.opts.onSearch?.({ ms, cached: true, nodes: hit.nodes });
        return { status: 200, body: { fen: pos.fen, nodes: hit.nodes, depth: Math.min(255, hit.depth), cached: true, ms, lines: hit.lines } };
      }
    }
    if (this.stopped) return { status: 503, body: { error: "busy" } };
    try {
      await this.acquire();
    } catch (error) {
      if (error instanceof Busy) return { status: 503, body: { error: "busy" } };
      throw error;
    }
    try {
      const result = await this.search(req.fen, req.moves, req.nodes, multipv);
      const cached = cachedFromSearch(pos.sideToMove, result);
      if (!cached) return { status: 500, body: { error: "internal" } };
      if (cacheable) {
        try {
          this.opts.cache!.put({ epd: pos.epd, engine: this.opts.cacheEngine(), nodes: req.nodes, multipv }, cached);
        } catch (error) {
          this.opts.log.warn("interactive cache write failed", { error });
        }
      }
      const lines = linesFromCache(cached, multipv);
      if (!lines) return { status: 500, body: { error: "internal" } };
      const ms = Math.max(0, Math.round(this.opts.clock.now() - started));
      this.opts.onSearch?.({ ms, cached: false, nodes: result.nodes });
      return {
        status: 200,
        body: { fen: pos.fen, nodes: Math.max(0, Math.round(result.nodes)), depth: Math.min(255, cached.depth), cached: false, ms, lines },
      };
    } catch (error) {
      if (error instanceof SearchTimeout) return { status: 504, body: { error: "timeout" } };
      this.opts.log.warn("interactive search failed", { reqId: req.reqId, error });
      return { status: 503, body: { error: "busy" } };
    } finally {
      this.release();
    }
  }

  /** SIGTERM: refuse new work, drop the waiters, quit the process. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.opts.clock.clearTimeout(this.idleTimer);
    this.idleTimer = null;
    for (const w of this.queue.splice(0)) {
      this.opts.clock.clearTimeout(w.timer);
      w.reject(new Busy());
    }
    await this.quit();
  }

  private fromCache(epd: string, nodes: number, multipv: number): { lines: EngineLineResult[]; nodes: number; depth: number } | null {
    const engine = this.opts.cacheEngine();
    if (!engine) return null;
    for (const key of cacheCandidates(nodes, multipv, this.opts.cacheBudgets)) {
      const hit = this.opts.cache!.get({ epd, engine, nodes: key.nodes, multipv: key.multipv });
      if (!hit) continue;
      const lines = linesFromCache(hit, multipv);
      if (lines) return { lines, nodes: key.nodes, depth: hit.depth };
    }
    return null;
  }

  /** Waits for the one search slot (FIFO), or rejects with Busy when the queue is full or the wait is too long. */
  private acquire(): Promise<void> {
    this.opts.clock.clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!this.running) {
      this.running = true;
      return Promise.resolve();
    }
    if (this.queue.length >= this.queueMax) return Promise.reject(new Busy());
    return new Promise<void>((resolve, reject) => {
      const waiter = new Waiter(resolve, reject, null);
      waiter.timer = this.opts.clock.setTimeout(() => {
        const i = this.queue.indexOf(waiter);
        if (i >= 0) this.queue.splice(i, 1);
        reject(new Busy());
      }, this.queueWaitMs);
      this.queue.push(waiter);
    });
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) {
      this.opts.clock.clearTimeout(next.timer);
      next.run();
      return;
    }
    this.running = false;
    this.armIdle();
  }

  private armIdle(): void {
    if (this.stopped || !this.engine) return;
    this.opts.clock.clearTimeout(this.idleTimer);
    this.idleTimer = this.opts.clock.setTimeout(() => {
      this.idleTimer = null;
      if (this.running) return;
      this.opts.log.info("interactive engine idle: exiting", { idleMs: this.idleMs });
      void this.quit();
    }, this.idleMs);
  }

  private async quit(): Promise<void> {
    const engine = this.engine;
    this.engine = null;
    this._state = "idle";
    if (engine) await engine.quit().catch(() => engine.kill());
  }

  private async ensure(): Promise<Engine> {
    if (this.engine) return this.engine;
    this.starting ??= (async () => {
      this._state = "starting";
      const engine = this.opts.factory();
      try {
        await engine.start();
      } catch (error) {
        this._state = "failed";
        engine.kill();
        throw error;
      }
      this.starts++;
      this.engine = engine;
      this._state = "ready";
      this.opts.log.info("interactive engine started", { name: engine.name, build: engine.buildId });
      return engine;
    })().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  /** One search under the deadline (process start included). A timeout kills the process. */
  private async search(fen: string, moves: readonly string[], nodes: number, multipv: number): Promise<SearchResult> {
    let timer: TimerHandle | null = null;
    let timedOut = false;
    const deadline = new Promise<never>((_, reject) => {
      timer = this.opts.clock.setTimeout(() => {
        timedOut = true;
        reject(new SearchTimeout(this.searchTimeoutMs));
      }, this.searchTimeoutMs);
    });
    const work = (async () => {
      const engine = await this.ensure();
      // Same clean state as every pipeline search (search.ts): the result depends only on position and budget.
      await engine.newGame();
      this.searches++;
      return engine.search({ fen, moves, nodes, multipv });
    })();
    try {
      return await Promise.race([work, deadline]);
    } catch (error) {
      // The process state is unknown after a timeout or an engine error: drop it, the next request starts a new one.
      const engine = this.engine;
      this.engine = null;
      this._state = timedOut ? "idle" : "failed";
      if (engine) {
        engine.kill();
        void engine.quit().catch(() => undefined);
      }
      work.catch(() => undefined);
      throw error;
    } finally {
      this.opts.clock.clearTimeout(timer);
    }
  }
}
