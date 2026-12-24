// Plays games between the web's bot ladder and the native one, in parallel processes, under the rules of the web's own
// harness (`playGame` of apps/web/scripts/calibrate-bots.ts): the same move choice, end rules, resignation rule, ply
// limit and openings as calibration.json, so the results are on the web's scale. Two things differ, for speed only:
// the "allows a mate in one" test runs in rc-uci instead of chess.js (check.ts proves both choices equal), and the 3 s
// cap on a search is off, because a busy machine would weaken the strong web rungs with it.

import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { MAX_PLIES, type Opening, RESIGN_CP, RESIGN_PLIES } from "../../../apps/web/scripts/calibrate-bots";
import { lineCp } from "../../../apps/web/features/engine/score";
import { engineSetup, hashString, LADDER, type LadderRow, lineScore, mulberry32, playsEnginePick, type PvLine } from "../../game-core/src/bot/strength";
import { applyUci, Chess, startPlyOf, toUci } from "../../game-core/src/rules/chess";
import { detectEnd } from "../../game-core/src/rules/end";
import { NativeEngine, REPO, WasmEngine, webEngine } from "./engines";

export type Weaken = { altPct: number; maxLossCp: number; randomPct: number };
/** A row of ladder/ladder-native.json. */
export interface NativeRow {
  elo: number;
  nodes: number;
  multiPv: number;
  weaken: Weaken | null;
}
export type Side = { kind: "web"; row: LadderRow } | { kind: "native"; row: NativeRow };

export const web = (elo: number): Side => {
  const row = LADDER.find((r) => r.elo === elo);
  if (!row) throw new Error(`no web rung ${elo}`);
  return { kind: "web", row };
};
export const native = (row: NativeRow): Side => ({ kind: "native", row });

/** The harness's row for a native rung: no Skill Level and no UCI_Elo, all weakening is ours. */
const harnessRow = (s: Side): LadderRow => (s.kind === "web" ? s.row : { ...s.row, limitStrength: false, uciElo: null, skill: null });

/** The knobs of a side, short and stable: a changed row needs new games. */
export function knobs(s: Side): string {
  const r = s.row;
  const w = r.weaken ? `a${r.weaken.altPct}l${r.weaken.maxLossCp}r${r.weaken.randomPct}` : "-";
  if (s.kind === "native") return `n${r.elo}:${r.nodes}x${r.multiPv}:${w}`;
  return `w${r.elo}:${createHash("sha256").update(JSON.stringify(s.row)).digest("hex").slice(0, 6)}`;
}

export interface Job {
  id: string;
  a: Side;
  b: Side;
  aWhite: boolean;
  startFen: string;
}

export interface Result {
  id: string;
  match: string;
  /** Score of side a. */
  score: number;
  reason: string;
  plies: number;
  ms: number;
}

export const matchKey = (a: Side, b: Side): string => `${knobs(a)} vs ${knobs(b)}`;

/** Games `from`..`from + count` of a match: each opening with both colours, then again with other seeds. */
export function matchGames(a: Side, b: Side, openings: readonly Opening[], count: number, from = 0): Job[] {
  return Array.from({ length: count }, (_, k) => {
    const i = from + k;
    const opening = openings[Math.floor(i / 2) % openings.length]!;
    const aWhite = i % 2 === 0;
    return { id: `${matchKey(a, b)}|${opening.id}|${aWhite ? "w" : "b"}|${Math.floor(i / (2 * openings.length))}`, a, b, aWhite, startFen: opening.fen };
  });
}

// ── One game ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `chooseBotMove` of strength.ts, move for move, with the mate-in-one test given as the list of safe moves (asked for
 * only when it is needed).
 */
export async function chooseMove(opts: {
  ref: string;
  ply: number;
  chess: Chess;
  row: LadderRow;
  lines: readonly PvLine[];
  engineBest: string;
  safeMoves: () => Promise<Set<string>>;
}): Promise<string> {
  const best = opts.lines[0];
  const legal = () => opts.chess.moves({ verbose: true }).map((m) => toUci(m));
  if (!best) return legal()[0] ?? "";
  if (best.mate !== undefined && best.mate > 0) return best.uci;
  const weaken = opts.row.weaken;
  if (!weaken) return opts.engineBest && playsEnginePick(opts.row) ? opts.engineBest : best.uci;
  const rng = mulberry32((hashString(opts.ref) + opts.ply) >>> 0);
  const r = rng();
  if (r >= weaken.randomPct + weaken.altPct) return best.uci;
  const safe = await opts.safeMoves();
  if (r < weaken.randomPct) {
    const moves = legal().filter((m) => safe.has(m));
    return moves.length ? moves[Math.floor(rng() * moves.length)]! : best.uci;
  }
  const alts = opts.lines.slice(1, 4).filter((l) => lineScore(best) - lineScore(l) < weaken.maxLossCp && safe.has(l.uci));
  return alts.length ? alts[Math.floor(rng() * alts.length)]!.uci : best.uci;
}

interface Player { row: LadderRow; engine: WasmEngine | NativeEngine }

async function playGame(opts: { ref: string; startFen: string; white: Player; black: Player; helper: NativeEngine }): Promise<{ score: number; reason: string; plies: number }> {
  const chess = new Chess(opts.startFen);
  const startPly = startPlyOf(opts.startFen);
  const moves: string[] = [];
  const stronger = opts.white.row.elo >= opts.black.row.elo ? "w" : "b";
  let strongerSign = 0;
  let streakSign = 0;
  let streak = 0;
  opts.white.engine.newGame();
  opts.black.engine.newGame();
  for (;;) {
    const side = chess.turn();
    const { row, engine } = side === "w" ? opts.white : opts.black;
    const setup = engineSetup(row, engine.eloFloor);
    if (setup.floorFallback) throw new Error("a UCI_Elo below the engine's floor");
    const r = await engine.search({ startFen: opts.startFen, moves, options: setup.options, go: setup.go, multiPv: setup.multiPv, stopAfterMs: 120_000 });
    if (r.capped) throw new Error("a search took two minutes");
    const lines = r.lines.map((l) => ({ uci: l.uci, ...(l.cp !== undefined && { cp: l.cp }), ...(l.mate !== undefined && { mate: l.mate }) }));
    const safeMoves = () => opts.helper.safeMoves(opts.startFen, moves);
    const move = (await chooseMove({ ref: opts.ref, ply: startPly + moves.length, chess, row, lines, engineBest: r.best, safeMoves })) || r.best;
    if (!move || !applyUci(chess, move)) throw new Error(`no legal move "${move}" in ${chess.fen()}`);
    moves.push(move);

    if (side === stronger) {
      const cp = lines[0] ? lineCp(lines[0]) : null;
      strongerSign = cp !== null && Math.abs(cp) > RESIGN_CP ? Math.sign(side === "w" ? cp : -cp) : 0;
    }
    if (strongerSign !== 0 && strongerSign === streakSign) streak++;
    else {
      streakSign = strongerSign;
      streak = strongerSign !== 0 ? 1 : 0;
    }
    const end = detectEnd(chess);
    if (end) return { score: end.winner === null ? 0.5 : end.winner === "w" ? 1 : 0, reason: end.method, plies: moves.length };
    if (streak >= RESIGN_PLIES) return { score: streakSign > 0 ? 1 : 0, reason: "adjudicated", plies: moves.length };
    if (moves.length >= MAX_PLIES) return { score: 0.5, reason: "ply_limit", plies: moves.length };
  }
}

// ── The worker process ──────────────────────────────────────────────────────────────────────────────────────────

async function serve() {
  const engines = new Map<string, WasmEngine | NativeEngine>();
  const engine = async (side: "a" | "b" | "helper", kind: Side["kind"]) => {
    const key = `${side}-${kind}`;
    let e = engines.get(key);
    if (!e) {
      e = kind === "web" ? await WasmEngine.start(webEngine().glue) : await NativeEngine.start();
      engines.set(key, e);
    }
    return e;
  };
  for await (const line of createInterface({ input: process.stdin })) {
    const job = JSON.parse(line) as Job;
    const t0 = Date.now();
    try {
      const a = { row: harnessRow(job.a), engine: await engine("a", job.a.kind) };
      const b = { row: harnessRow(job.b), engine: await engine("b", job.b.kind) };
      const helper = (await engine("helper", "native")) as NativeEngine;
      const rec = await playGame({ ref: job.id, startFen: job.startFen, white: job.aWhite ? a : b, black: job.aWhite ? b : a, helper });
      const result: Result = { id: job.id, match: matchKey(job.a, job.b), score: job.aWhite ? rec.score : 1 - rec.score, reason: rec.reason, plies: rec.plies, ms: Date.now() - t0 };
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } catch (e) {
      for (const x of engines.values()) x.close();
      engines.clear();
      process.stdout.write(`${JSON.stringify({ id: job.id, error: e instanceof Error ? e.message : String(e) })}\n`);
    }
  }
  for (const e of engines.values()) e.close();
}

// ── The pool ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Worker processes over one results file. Finished games are kept, so a stopped run goes on where it was. */
export class Pool {
  readonly results = new Map<string, Result>();
  private workers: { child: ChildProcess; busy: ((r: Result | { error: string }) => void) | null }[] = [];

  constructor(
    readonly file: string,
    readonly size: number,
  ) {
    if (existsSync(file)) for (const l of readFileSync(file, "utf8").split("\n")) if (l) { const r = JSON.parse(l) as Result; this.results.set(r.id, r); }
    const tsx = path.join(REPO, "apps", "web", "node_modules", ".bin", "tsx");
    for (let i = 0; i < size; i++) {
      const child = spawn(tsx, [fileURLToPath(import.meta.url), "--serve"], { stdio: ["pipe", "pipe", "ignore"] });
      const w: (typeof this.workers)[number] = { child, busy: null };
      createInterface({ input: child.stdout! }).on("line", (l) => { const f = w.busy; w.busy = null; f?.(JSON.parse(l)); });
      child.on("exit", () => { const f = w.busy; w.busy = null; f?.({ error: "worker exited" }); });
      this.workers.push(w);
    }
  }

  /** Plays the jobs that have no result yet; returns the results of all jobs that finished before `deadline`. */
  async play(jobs: Job[], opts: { deadline?: number; onResult?: (r: Result) => void } = {}): Promise<Result[]> {
    const todo = jobs.filter((j) => !this.results.has(j.id));
    let next = 0;
    let failures = 0;
    await Promise.all(
      this.workers.map(async (w) => {
        while (next < todo.length && Date.now() < (opts.deadline ?? Infinity)) {
          const job = todo[next++]!;
          const r = await new Promise<Result | { error: string }>((resolve) => {
            w.busy = resolve;
            w.child.stdin!.write(`${JSON.stringify(job)}\n`);
          });
          if ("error" in r) {
            console.error(`${job.id}: ${r.error}`);
            if (++failures > 10) throw new Error("too many failed games");
            todo.push(job);
            continue;
          }
          this.results.set(r.id, r);
          appendFileSync(this.file, `${JSON.stringify(r)}\n`);
          opts.onResult?.(r);
        }
      }),
    );
    return jobs.flatMap((j) => this.results.get(j.id) ?? []);
  }

  close() {
    for (const w of this.workers) w.child.stdin!.end();
  }
}

// ── Statistics ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface Score {
  games: number;
  wins: number;
  draws: number;
  losses: number;
  /** Share of the points of side a. */
  score: number;
  /** Elo of side a over side b, and half the width of its 95 % interval (from the observed spread of the results). */
  elo: number;
  ci95: number;
}

export function scoreOf(results: readonly Result[]): Score {
  const games = results.length;
  const wins = results.filter((r) => r.score === 1).length;
  const draws = results.filter((r) => r.score === 0.5).length;
  const losses = games - wins - draws;
  // One virtual draw keeps a shut-out finite, as in the web's fit.
  const n = games + 1;
  const p = (wins + draws / 2 + 0.5) / n;
  const variance = (wins * (1 - p) ** 2 + losses * p ** 2 + (draws + 1) * (0.5 - p) ** 2) / n;
  const elo = -400 * Math.log10(1 / p - 1);
  const slope = 400 / (Math.LN10 * p * (1 - p));
  return { games, wins, draws, losses, score: games ? (wins + draws / 2) / games : 0, elo, ci95: 1.96 * slope * Math.sqrt(variance / n) };
}

export const show = (s: Score): string => `${s.wins}/${s.draws}/${s.losses} of ${s.games}, ${(100 * s.score).toFixed(1)} %, ${s.elo >= 0 ? "+" : ""}${s.elo.toFixed(0)} ± ${s.ci95.toFixed(0)}`;

if (process.argv.includes("--serve") && process.argv[1] === fileURLToPath(import.meta.url)) await serve();
