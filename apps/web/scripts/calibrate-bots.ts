// Bot ladder calibration (phase-09 plan 8.12, P2 handoff H-06; WP-J).
//
// Plays the ladder rows of packages/game-core/src/bot/strength.ts against each other with the browser's exact
// settings (engineSetup → `setoption` + `go nodes N`, the 3 s stop cap, Hash 16 MB, the seeded weakening layer of
// chooseBotMove, `bestmove` as the fallback) on the same stockfish-18-lite-single WASM build the browser loads
// (public/workers/sf18-<ENGINE_HASH>/, run under Node as a child process per side), from 50 balanced openings
// (packages/chess-fixtures/calibration/openings.epd) with both colours. It fits Elo by maximum likelihood with the
// 1400 row pinned at 1400 and tunes a row that misses its shown number by more than 75 (at most 3 rounds).
//
// The ladder is calibrated outward from the pinned 1400 row: 1200 against 1400, then 1000 against 1200, … (and 1600
// against 1400, 1800 against 1600, …, on a second branch at the same time). A row is settled (on target, or out of
// rounds) before the next row out is played against it, so a tuned row only replays its own link. The cross-checks
// (400–800, 800–1200, 1200–1600) run last, with the final rows. Every game is appended to <out>/games.jsonl and the
// tuning state to <out>/state.json, so a stopped run resumes where it left off.
//
//   npx tsx scripts/calibrate-bots.ts run --out <dir> [--concurrency 4] [--max-minutes N]
//   npx tsx scripts/calibrate-bots.ts report --out <dir> [--write]      # --write: packages/game-core/src/bot/calibration.json
//   npx tsx scripts/calibrate-bots.ts check-openings [--engine <uci binary>] [--depth 22]
//
// Never run it on the OCI boxes (they host the live socket on 1 OCPU). Node budgets make the result hold on a phone.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { chooseBotMove, engineSetup, LADDER, type LadderRow, type PvLine } from "@repo/game-core/bot/strength";
import { BOT_STOP_AFTER_MS, INITIAL_FEN } from "@repo/game-core/constants";
import { applyUci, Chess, startPlyOf } from "@repo/game-core/rules/chess";
import { detectEnd } from "@repo/game-core/rules/end";
import { ENGINE_GLUE, ENGINE_HASH, ENGINE_WASM } from "../features/engine/manifest";
import { lineCp } from "../features/engine/score";
import {
  ENGINE_HASH_MB,
  LineCollector,
  parseBestMove,
  parseEloFloor,
  parseInfoLine,
  positionCommand,
  setOption,
  type UciLine,
} from "../features/engine/uci";
import { engineHash } from "./build-engine-assets.mjs";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(WEB, "..", "..");
export const OPENINGS_PATH = path.join(REPO, "packages", "chess-fixtures", "calibration", "openings.epd");
export const CALIBRATION_PATH = path.join(REPO, "packages", "game-core", "src", "bot", "calibration.json");

// ── Constants (plan 8.12) ───────────────────────────────────────────────────────────────────────────────────────

/** The row whose rating is fixed: Stockfish's own `UCI_Elo` scale anchors the ladder from 1400 up. */
export const ANCHOR = 1400;
/** A row is calibrated when its estimate is within this many points of its shown number. */
export const TOLERANCE = 75;
/** Tuning rounds per row after the first measurement. */
export const MAX_TUNING_ROUNDS = 3;
export const ADJACENT_GAMES = 200;
export const CROSS_GAMES = 100;
export const CROSS_CHECKS: readonly (readonly [number, number])[] = [
  [400, 800],
  [800, 1200],
  [1200, 1600],
];
/** Resign: the stronger side's search reports |eval| above this … */
export const RESIGN_CP = 1000;
/** … for this many consecutive plies (three of its own searches in a row). */
export const RESIGN_PLIES = 6;
/** Draw when the game reaches this many plies from the opening position. */
export const MAX_PLIES = 200;
/** Virtual draws added per played pair in the fit (keeps a 100 % score finite; < 1 Elo at 200 games). */
export const PRIOR_DRAWS = 1;
/** Elo gained per unit of the tuning parameter, before two measurements give a secant: weakening rows double the node
 *  budget and halve the weakening shares per unit; limit-strength rows move `UCI_Elo` one for one. */
export const SLOPE_WEAKEN = 250;
export const SLOPE_LIMIT = 1;
/** After the cross-checks: passes that retune the row the global fit puts furthest outside ±75 (rounds left). */
export const MAX_GLOBAL_PASSES = 3;
/** `UCI_Elo` range of Stockfish 18. */
export const UCI_ELO_MAX = 3190;

// ── Openings ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Opening {
  id: string;
  name: string;
  /** Full FEN (move counters from replaying the moves in `c0`). */
  fen: string;
  epd: string;
  /** Centipawns for the side to move, as recorded (`ce`). */
  ce: number | null;
}

/** Parses the openings EPD; every position is rebuilt from its `c0` moves and must equal its EPD fields. */
export function parseOpenings(text: string): Opening[] {
  const out: Opening[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const fields = line.split(/\s+/);
    const epd = fields.slice(0, 4).join(" ");
    const opsText = fields.slice(4).join(" ");
    const ops = new Map<string, string>();
    for (const m of opsText.matchAll(/([A-Za-z]\w*)\s+(?:"([^"]*)"|([^;]*));/g)) ops.set(m[1]!, (m[2] ?? m[3] ?? "").trim());
    const id = ops.get("id");
    const c0 = ops.get("c0");
    if (!id || !c0) throw new Error(`opening without id or c0: ${line}`);
    const sep = c0.indexOf(": ");
    if (sep < 0) throw new Error(`${id}: c0 must be "<name>: <moves>"`);
    const chess = new Chess(INITIAL_FEN);
    for (const tok of c0.slice(sep + 2).split(/\s+/)) {
      if (!tok || /^\d+\.+$/.test(tok)) continue;
      try {
        chess.move(tok);
      } catch {
        throw new Error(`${id}: illegal move ${tok}`);
      }
    }
    const fen = chess.fen();
    if (fen.split(" ").slice(0, 4).join(" ") !== epd) throw new Error(`${id}: the moves reach ${fen}, not ${epd}`);
    const ce = ops.has("ce") ? Number(ops.get("ce")) : null;
    out.push({ id, name: c0.slice(0, sep), fen, epd, ce: ce !== null && Number.isFinite(ce) ? ce : null });
  }
  return out;
}

export function loadOpenings(file: string = OPENINGS_PATH): Opening[] {
  return parseOpenings(readFileSync(file, "utf8"));
}

// ── Schedule ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PairSpec {
  /** The weaker shown number. */
  a: number;
  b: number;
  games: number;
  kind: "adjacent" | "cross";
}

/** The 9 adjacent pairs × 200 games plus the three cross-checks × 100 (2,100 games for the 10-row ladder). */
export function schedulePairs(elos: readonly number[] = LADDER.map((r) => r.elo)): PairSpec[] {
  const sorted = [...elos].sort((x, y) => x - y);
  const pairs: PairSpec[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) pairs.push({ a: sorted[i]!, b: sorted[i + 1]!, games: ADJACENT_GAMES, kind: "adjacent" });
  for (const [a, b] of CROSS_CHECKS) if (sorted.includes(a) && sorted.includes(b)) pairs.push({ a, b, games: CROSS_GAMES, kind: "cross" });
  return pairs;
}

export interface ScheduledGame {
  /** Stable id: pair, opening, colours, repetition and both rows' knob signatures (a retuned row needs new games). */
  id: string;
  pair: string;
  white: number;
  black: number;
  opening: Opening;
  rep: number;
}

export const pairKey = (a: number, b: number): string => `${Math.min(a, b)}-${Math.max(a, b)}`;

/** A row's knob signature: changes whenever a knob does. */
export function rowSignature(row: LadderRow): string {
  const knobs = [row.limitStrength, row.uciElo, row.skill, row.nodes, row.multiPv, row.weaken?.altPct ?? null, row.weaken?.maxLossCp ?? null, row.weaken?.randomPct ?? null];
  return createHash("sha256").update(JSON.stringify(knobs)).digest("hex").slice(0, 8);
}

/** Games of one pair: the openings in order, each with the weaker row as White then as Black, repeated to `games`. */
export function pairGames(pair: PairSpec, openings: readonly Opening[], rowOf: (elo: number) => LadderRow): ScheduledGame[] {
  if (openings.length === 0) throw new Error("no openings");
  if (pair.games % 2 !== 0) throw new Error("a pair plays an even number of games (both colours per opening)");
  const sigA = rowSignature(rowOf(pair.a));
  const sigB = rowSignature(rowOf(pair.b));
  const key = pairKey(pair.a, pair.b);
  const out: ScheduledGame[] = [];
  for (let i = 0; i < pair.games; i++) {
    const opening = openings[Math.floor(i / 2) % openings.length]!;
    const rep = Math.floor(i / (2 * openings.length));
    const aWhite = i % 2 === 0;
    const white = aWhite ? pair.a : pair.b;
    const black = aWhite ? pair.b : pair.a;
    out.push({ id: `${key}|${opening.id}|w${white}|r${rep}|${sigA}.${sigB}`, pair: key, white, black, opening, rep });
  }
  return out;
}

// ── Engine ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SearchJob {
  startFen: string;
  moves: readonly string[];
  options: readonly (readonly [string, string])[];
  go: string;
  multiPv: number;
  stopAfterMs: number;
}

export interface SearchOutcome {
  /** `bestmove` ("" when the engine has none). */
  best: string;
  /** The lines the browser keeps: the latest per multipv slot, best first, at most `multiPv`. */
  lines: UciLine[];
  /** True when the stop cap ended the search. */
  capped: boolean;
}

export interface CalEngine {
  readonly eloFloor: number | null;
  /** `ucinewgame` before the next search. */
  newGame(): void;
  search(job: SearchJob): Promise<SearchOutcome>;
  close(): void;
}

/** Runs the browser's glue file as a CommonJS main module (apps/web is `"type": "module"`), so it speaks UCI on stdio. */
const CJS_BOOT =
  'const M=require("module"),fs=require("fs"),p=require("path");const f=process.argv[1];const m=new M(f,null);' +
  "m.filename=f;m.paths=M._nodeModulePaths(p.dirname(f));process.mainModule=m;m._compile(fs.readFileSync(f,\"utf8\"),f);";

export const ENGINE_START_TIMEOUT_MS = 30_000;
/** A search that has not answered this long after its stop cap is a hung engine. */
export const ENGINE_HANG_MS = 30_000;

/** The shipped engine folder, after checking its files hash to ENGINE_HASH. */
export function shippedEngine(): { glue: string; build: string } {
  const dir = path.join(WEB, "public", "workers", `sf18-${ENGINE_HASH}`);
  const glue = path.join(dir, ENGINE_GLUE);
  const wasm = path.join(dir, ENGINE_WASM);
  if (!existsSync(glue) || !existsSync(wasm)) throw new Error(`engine folder ${dir} is missing; run node scripts/build-engine-assets.mjs`);
  const hash = engineHash(readFileSync(glue), readFileSync(wasm));
  if (hash !== ENGINE_HASH) throw new Error(`engine files hash to ${hash}, ENGINE_HASH is ${ENGINE_HASH}`);
  return { glue, build: `sf18-lite-${hash}` };
}

/** One stockfish-18-lite-single process; one search at a time, the same command sequence as the browser session. */
export class WasmEngine implements CalEngine {
  eloFloor: number | null = null;
  private child: ChildProcessWithoutNullStreams;
  private sink: ((line: string) => void) | null = null;
  private pendingNewGame = false;
  private dead: Error | null = null;

  private constructor(glue: string) {
    this.child = spawn(process.execPath, ["--input-type=commonjs", "-e", CJS_BOOT, glue], {
      stdio: ["pipe", "pipe", "pipe"],
      // The engine needs nothing from this process's environment (and gets none of its secrets).
      env: { PATH: process.env.PATH ?? "", NODE_ENV: "production" },
    });
    createInterface({ input: this.child.stdout }).on("line", (l) => this.sink?.(l));
    this.child.stderr.on("data", () => {});
    this.child.on("exit", (code) => {
      this.dead = new Error(`engine exited (${code})`);
      this.sink?.("__exit__");
    });
  }

  static async start(glue: string): Promise<WasmEngine> {
    const e = new WasmEngine(glue);
    const out: string[] = [];
    await e.until((l) => {
      out.push(l);
      return l.trim() === "uciok";
    }, ["uci"]);
    e.eloFloor = parseEloFloor(out.join("\n"));
    await e.until((l) => l.trim() === "readyok", [setOption("Hash", ENGINE_HASH_MB), "isready"]);
    return e;
  }

  private post(cmd: string) {
    if (!this.dead) this.child.stdin.write(`${cmd}\n`);
  }

  private until(done: (line: string) => boolean, commands: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.sink = null;
        reject(new Error("engine did not start in time"));
      }, ENGINE_START_TIMEOUT_MS);
      this.sink = (l) => {
        if (l === "__exit__") {
          clearTimeout(timer);
          this.sink = null;
          reject(this.dead ?? new Error("engine exited"));
        } else if (done(l)) {
          clearTimeout(timer);
          this.sink = null;
          resolve();
        }
      };
      for (const c of commands) this.post(c);
    });
  }

  newGame(): void {
    this.pendingNewGame = true;
  }

  search(job: SearchJob): Promise<SearchOutcome> {
    if (this.dead) return Promise.reject(this.dead);
    if (this.sink) return Promise.reject(new Error("one search at a time"));
    return new Promise((resolve, reject) => {
      const collector = new LineCollector();
      let capped = false;
      let hang: NodeJS.Timeout | null = null;
      const cap = setTimeout(() => {
        capped = true;
        this.post("stop");
        hang = setTimeout(() => {
          this.sink = null;
          this.close();
          reject(new Error("engine did not answer stop"));
        }, ENGINE_HANG_MS);
      }, job.stopAfterMs);
      this.sink = (line) => {
        if (line === "__exit__") {
          clearTimeout(cap);
          if (hang) clearTimeout(hang);
          this.sink = null;
          reject(this.dead ?? new Error("engine exited"));
          return;
        }
        const best = parseBestMove(line);
        if (best !== null) {
          clearTimeout(cap);
          if (hang) clearTimeout(hang);
          this.sink = null;
          const lines = collector.lines(job.multiPv);
          resolve({ best: best || lines[0]?.uci || "", lines, capped });
          return;
        }
        const info = parseInfoLine(line);
        if (info) collector.push(info);
      };
      if (this.pendingNewGame) {
        this.pendingNewGame = false;
        this.post("ucinewgame");
      }
      for (const [name, value] of job.options) this.post(setOption(name, value));
      this.post(positionCommand(job.startFen, job.moves));
      this.post(job.go);
    });
  }

  close(): void {
    if (this.dead) return;
    this.post("quit");
    const child = this.child;
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }, 1000).unref();
  }
}

// ── One game ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Player {
  row: LadderRow;
  engine: CalEngine;
}

export type GameReason = "checkmate" | "stalemate" | "insufficient_material" | "threefold" | "fifty_move" | "adjudicated" | "ply_limit";

export interface GameRecord {
  /** White's score: 1, 0.5 or 0. */
  score: number;
  reason: GameReason;
  plies: number;
  moves: string[];
  /** Searches the 3 s stop cap ended. */
  capped: number;
}

const toPv = (lines: readonly UciLine[]): PvLine[] =>
  lines.map((l) => {
    const pv: PvLine = { uci: l.uci };
    if (l.cp !== undefined) pv.cp = l.cp;
    if (l.mate !== undefined) pv.mate = l.mate;
    return pv;
  });

/**
 * Plays one game from `startFen` (plan 8.12 adjudication): P2's end rules (checkmate, stalemate, insufficient
 * material, threefold, fifty moves) first; then resignation once the stronger side's search has reported
 * |eval| > 1000 cp (same sign) on every ply of the last 6 (three of its searches in a row; mates count); then a draw
 * at `maxPlies`. Each move is chosen exactly as useBotEngine.reply does: engineSetup for the row and the engine's
 * `UCI_Elo` floor, the search, chooseBotMove (seeded by `ref` + ply), and `bestmove` when that returns nothing.
 */
export async function playGame(opts: {
  ref: string;
  startFen: string;
  white: Player;
  black: Player;
  maxPlies?: number;
}): Promise<GameRecord> {
  const maxPlies = opts.maxPlies ?? MAX_PLIES;
  const chess = new Chess(opts.startFen);
  const startPly = startPlyOf(opts.startFen);
  const moves: string[] = [];
  const stronger = opts.white.row.elo >= opts.black.row.elo ? "w" : "b";
  let strongerSign = 0;
  let streakSign = 0;
  let streak = 0;
  let capped = 0;
  opts.white.engine.newGame();
  opts.black.engine.newGame();
  for (;;) {
    const side = chess.turn();
    const player = side === "w" ? opts.white : opts.black;
    const setup = engineSetup(player.row, player.engine.eloFloor);
    const fen = chess.fen();
    const r = await player.engine.search({
      startFen: opts.startFen,
      moves: [...moves],
      options: setup.options,
      go: setup.go,
      multiPv: setup.multiPv,
      stopAfterMs: BOT_STOP_AFTER_MS,
    });
    if (r.capped) capped++;
    const move = chooseBotMove({ ref: opts.ref, ply: startPly + moves.length, fen, row: setup, lines: toPv(r.lines), engineBest: r.best }) || r.best;
    if (!move || !applyUci(chess, move)) throw new Error(`${opts.ref}: no legal move "${move}" in ${fen}`);
    moves.push(move);

    if (side === stronger) {
      const top = r.lines[0];
      const cp = top ? lineCp(top) : null;
      const white = cp === null ? null : side === "w" ? cp : -cp;
      strongerSign = white !== null && Math.abs(white) > RESIGN_CP ? Math.sign(white) : 0;
    }
    if (strongerSign !== 0 && strongerSign === streakSign) streak++;
    else {
      streakSign = strongerSign;
      streak = strongerSign !== 0 ? 1 : 0;
    }

    const end = detectEnd(chess);
    if (end) {
      const score = end.winner === null ? 0.5 : end.winner === "w" ? 1 : 0;
      return { score, reason: end.method, plies: moves.length, moves, capped };
    }
    if (streak >= RESIGN_PLIES) return { score: streakSign > 0 ? 1 : 0, reason: "adjudicated", plies: moves.length, moves, capped };
    if (moves.length >= maxPlies) return { score: 0.5, reason: "ply_limit", plies: moves.length, moves, capped };
  }
}

// ── Elo fit ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Outcome {
  white: number;
  black: number;
  /** White's score. */
  score: number;
}

export interface RowFit {
  measured: number;
  /** Half-width of the 95 % interval, relative to the pinned anchor (0 for the anchor). */
  ci95: number;
  games: number;
}

const K = Math.LN10 / 400;
const expected = (ri: number, rj: number) => 1 / (1 + 10 ** ((rj - ri) / 400));

/** Solves A x = b (Gaussian elimination, partial pivoting). */
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    [m[c], m[p]] = [m[p]!, m[c]!];
    const pivot = m[c]![c]!;
    if (Math.abs(pivot) < 1e-12) throw new Error("singular system in the Elo fit");
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / pivot;
      if (f === 0) continue;
      for (let k = c; k <= n; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

/**
 * Maximum-likelihood Elo of every row connected to the anchor by played games (draws as half points), the anchor
 * pinned. The 95 % interval comes from the inverse of the observed information. `PRIOR_DRAWS` virtual draws per
 * played pair keep a perfect score finite.
 */
export function fitElo(outcomes: readonly Outcome[], opts: { anchor?: number; prior?: number } = {}): Map<number, RowFit> {
  const anchor = opts.anchor ?? ANCHOR;
  const prior = opts.prior ?? PRIOR_DRAWS;
  const pairs = new Map<string, { i: number; j: number; n: number; s: number }>();
  const games = new Map<number, number>();
  for (const o of outcomes) {
    const [i, j, s] = o.white < o.black ? [o.white, o.black, o.score] : [o.black, o.white, 1 - o.score];
    if (i === j) continue;
    const key = `${i}-${j}`;
    const p = pairs.get(key) ?? { i, j, n: 0, s: 0 };
    p.n++;
    p.s += s;
    pairs.set(key, p);
    games.set(i, (games.get(i) ?? 0) + 1);
    games.set(j, (games.get(j) ?? 0) + 1);
  }
  const adj = new Map<number, number[]>();
  for (const { i, j } of pairs.values()) {
    adj.set(i, [...(adj.get(i) ?? []), j]);
    adj.set(j, [...(adj.get(j) ?? []), i]);
  }
  const out = new Map<number, RowFit>();
  if (!adj.has(anchor)) return out;
  const connected = new Set<number>([anchor]);
  const queue = [anchor];
  while (queue.length) {
    for (const n of adj.get(queue.shift()!) ?? []) {
      if (connected.has(n)) continue;
      connected.add(n);
      queue.push(n);
    }
  }
  const free = [...connected].filter((x) => x !== anchor).sort((x, y) => x - y);
  const idx = new Map(free.map((x, k) => [x, k]));
  const rating = new Map<number, number>([...connected].map((x) => [x, x]));
  const used = [...pairs.values()].filter((p) => connected.has(p.i));

  const system = () => {
    const g = free.map(() => 0);
    const info = free.map(() => free.map(() => 0));
    for (const p of used) {
      const n = p.n + prior;
      const s = p.s + prior / 2;
      const e = expected(rating.get(p.i)!, rating.get(p.j)!);
      const grad = K * (s - n * e);
      const w = K * K * n * e * (1 - e);
      const a = idx.get(p.i);
      const b = idx.get(p.j);
      if (a !== undefined) {
        g[a]! += grad;
        info[a]![a]! += w;
      }
      if (b !== undefined) {
        g[b]! -= grad;
        info[b]![b]! += w;
      }
      if (a !== undefined && b !== undefined) {
        info[a]![b]! -= w;
        info[b]![a]! -= w;
      }
    }
    return { g, info };
  };

  for (let iter = 0; iter < 200 && free.length; iter++) {
    const { g, info } = system();
    const step = solve(info, g).map((d) => Math.max(-300, Math.min(300, d)));
    free.forEach((x, k) => rating.set(x, rating.get(x)! + step[k]!));
    if (Math.max(...step.map(Math.abs)) < 1e-7) break;
  }
  const { info } = system();
  out.set(anchor, { measured: anchor, ci95: 0, games: games.get(anchor) ?? 0 });
  free.forEach((x, k) => {
    const unit = free.map((_, c) => (c === k ? 1 : 0));
    const variance = free.length ? solve(info, unit)[k]! : 0;
    out.set(x, { measured: rating.get(x)!, ci95: 1.96 * Math.sqrt(Math.max(0, variance)), games: games.get(x) ?? 0 });
  });
  return out;
}

// ── Tuning ──────────────────────────────────────────────────────────────────────────────────────────────────────

const round = (x: number, step: number) => Number((Math.round(x / step + 1e-9) * step).toFixed(6));

/** Range of the tuning parameter: `UCI_Elo` points for limit-strength rows, doublings for weakening rows. */
export const T_RANGE = { limit: [-800, 800], weaken: [-6, 3] } as const;
/** Shares the weakening layer grows toward when a row is made weaker (t < 0), and their caps. */
export const WEAKEN_GROWTH = { altPct: 0.05, randomPct: 0.03 } as const;
export const WEAKEN_CAP = { altPct: 0.6, randomPct: 0.5 } as const;

export type RowKind = keyof typeof T_RANGE;
export const kindOf = (row: LadderRow): RowKind => (row.limitStrength && row.uciElo !== null ? "limit" : "weaken");

/**
 * A row moved by `t` units of strength. Limit-strength rows shift `UCI_Elo` by `t` (clamped to the engine's range).
 * Weakening rows scale the node budget by 2^t; with t > 0 the weakening shares shrink by 2^-t, with t < 0 they grow
 * as share·2^-t + growth·(2^-t − 1) (so a row whose random share is 0 can still get one), capped. `t = 0` is the
 * row itself.
 */
export function tunedRow(base: LadderRow, t: number, eloFloor: number | null = null): LadderRow {
  if (t === 0) return base;
  if (kindOf(base) === "limit") {
    const uciElo = Math.min(UCI_ELO_MAX, Math.max(eloFloor ?? 0, round(base.uciElo! + t, 10)));
    return { ...base, uciElo };
  }
  const g = 2 ** -t;
  const share = (v: number, key: "altPct" | "randomPct") =>
    Math.min(WEAKEN_CAP[key], round(t > 0 ? v * g : v * g + WEAKEN_GROWTH[key] * (g - 1), 0.01));
  const weaken = base.weaken
    ? { altPct: share(base.weaken.altPct, "altPct"), maxLossCp: base.weaken.maxLossCp, randomPct: share(base.weaken.randomPct, "randomPct") }
    : null;
  return { ...base, nodes: Math.max(50, round(base.nodes * 2 ** t, 50)), weaken };
}

export const DEFAULT_SLOPE: Record<RowKind, number> = { limit: SLOPE_LIMIT, weaken: SLOPE_WEAKEN };

/** Largest move of the tuning parameter in one round (a near-shutout only says "at least this far off"). */
export const MAX_STEP: Record<RowKind, number> = { limit: 400, weaken: 2.5 };
/** Measurements with a wider 95 % interval than this do not feed the secant. */
export const SECANT_MAX_CI = 150;

export interface TuningPoint {
  t: number;
  measured: number;
  ci95?: number | undefined;
}

/** The slope of the last two measurements, when they differ in `t`, are both well determined and the slope is sane. */
export function secant(history: readonly TuningPoint[], kind: RowKind): number | null {
  const last = history.at(-1);
  const prev = history.at(-2);
  if (!last || !prev || prev.t === last.t) return null;
  if ((last.ci95 ?? 0) > SECANT_MAX_CI || (prev.ci95 ?? 0) > SECANT_MAX_CI) return null;
  const s = (last.measured - prev.measured) / (last.t - prev.t);
  const d = DEFAULT_SLOPE[kind];
  return Number.isFinite(s) && s >= d / 5 && s <= d * 5 ? s : null;
}

/**
 * The next tuning parameter: a Newton step on the secant of this row's last two measurements, else on `slopeHint`
 * (the inward row's), else on the default slope; at most MAX_STEP per round, within T_RANGE.
 */
export function nextT(history: readonly TuningPoint[], shown: number, kind: RowKind, slopeHint?: number | null): number {
  const last = history.at(-1);
  if (!last) return 0;
  const slope = secant(history, kind) ?? slopeHint ?? DEFAULT_SLOPE[kind];
  const step = Math.max(-MAX_STEP[kind], Math.min(MAX_STEP[kind], (shown - last.measured) / slope));
  const [lo, hi] = T_RANGE[kind];
  return Math.max(lo, Math.min(hi, round(last.t + step, kind === "limit" ? 10 : 0.01)));
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface RowState {
  t: number;
  rounds: number;
  history: { t: number; measured: number; ci95: number; games: number }[];
  settled: boolean;
}

export interface RunState {
  v: 1;
  build: string;
  /** The ladder the run tunes from (strength.ts when the run started); `t = 0` is this row. */
  base: LadderRow[];
  rows: Record<string, RowState>;
  crossDone: boolean;
  /** Global passes done after the cross-checks. */
  globalPasses?: number;
}

export interface GameLine {
  id: string;
  pair: string;
  white: number;
  black: number;
  opening: string;
  rep: number;
  score: number;
  reason: GameReason;
  plies: number;
  capped: number;
  ms: number;
  moves: string;
  at: string;
}

/** The low branch (1200 against 1400, then outward) and the high branch (1600 against 1400, then outward). */
export function branches(elos: readonly number[] = LADDER.map((r) => r.elo), anchor = ANCHOR): number[][] {
  const sorted = [...elos].sort((x, y) => x - y);
  return [sorted.filter((e) => e < anchor).reverse(), sorted.filter((e) => e > anchor)];
}

/** The row a row is measured against: its neighbour toward the anchor. */
export function inwardOf(elo: number, elos: readonly number[] = LADDER.map((r) => r.elo), anchor = ANCHOR): number {
  const sorted = [...elos].sort((x, y) => x - y);
  const i = sorted.indexOf(elo);
  if (i < 0 || elo === anchor) throw new Error(`no inward neighbour for ${elo}`);
  return elo < anchor ? sorted[i + 1]! : sorted[i - 1]!;
}


// One game slot = one worker thread with its own pair of engine processes. The move bookkeeping (chooseBotMove's
// mate-in-one guard over every legal move, end detection) is chess.js work on the calling thread, as it is in the
// browser's tab; in threads, four games do it in parallel instead of queueing on one.

interface SlotJob {
  ref: string;
  startFen: string;
  white: LadderRow;
  black: LadderRow;
}

type SlotReply = { ok: true; rec: GameRecord } | { ok: false; error: string };

class ThreadSlot {
  private worker: Worker;
  private pending: { resolve: (r: GameRecord) => void; reject: (e: Error) => void } | null = null;
  dead = false;

  constructor(glue: string) {
    // The worker loads this file again through tsx's API (Node's own type stripping would claim a .ts worker entry
    // before tsx's hooks) and serves games.
    const self = JSON.stringify(import.meta.url);
    const boot = `import(${JSON.stringify(import.meta.resolve("tsx/esm/api"))}).then((m) => m.tsImport(${self}, ${self}))`;
    this.worker = new Worker(boot, { eval: true, workerData: { calibrateSlot: glue } });
    this.worker.on("message", (m: SlotReply) => {
      const p = this.pending;
      this.pending = null;
      if (!p) return;
      if (m.ok) p.resolve(m.rec);
      else p.reject(new Error(m.error));
    });
    const fail = (e: unknown) => {
      this.dead = true;
      this.pending?.reject(e instanceof Error ? e : new Error(String(e)));
      this.pending = null;
    };
    this.worker.on("error", fail);
    this.worker.on("exit", (code) => fail(new Error(`slot thread exited (${code})`)));
  }

  play(job: SlotJob): Promise<GameRecord> {
    if (this.dead) return Promise.reject(new Error("slot thread is gone"));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.worker.postMessage(job);
    });
  }

  close() {
    this.dead = true;
    this.worker.postMessage("close");
    setTimeout(() => void this.worker.terminate(), 2000).unref();
  }
}

/** The worker thread's side of a slot: engines start on the first game and restart after a failure. */
function serveSlot(glue: string) {
  const port = parentPort!;
  let engines: { white: WasmEngine; black: WasmEngine } | null = null;
  const closeEngines = () => {
    engines?.white.close();
    engines?.black.close();
    engines = null;
  };
  port.on("message", (job: SlotJob | "close") => {
    if (job === "close") {
      closeEngines();
      port.close();
      return;
    }
    void (async () => {
      try {
        engines ??= { white: await WasmEngine.start(glue), black: await WasmEngine.start(glue) };
        const rec = await playGame({ ref: job.ref, startFen: job.startFen, white: { row: job.white, engine: engines.white }, black: { row: job.black, engine: engines.black } });
        port.postMessage({ ok: true, rec } satisfies SlotReply);
      } catch (err) {
        closeEngines();
        port.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) } satisfies SlotReply);
      }
    })();
  });
}

class Run {
  readonly gamesFile: string;
  readonly stateFile: string;
  readonly results = new Map<string, GameLine>();
  state: RunState;
  readonly base: Map<number, LadderRow>;
  eloFloor: number | null = null;
  private stopAt: number;
  stopping = false;
  private idle: ThreadSlot[] = [];
  private waiters: (() => void)[] = [];
  private slots: number;
  private started = 0;

  constructor(
    readonly out: string,
    readonly engine: { glue: string; build: string },
    readonly openings: Opening[],
    concurrency: number,
    maxMinutes: number | null,
  ) {
    mkdirSync(out, { recursive: true });
    this.gamesFile = path.join(out, "games.jsonl");
    this.stateFile = path.join(out, "state.json");
    this.slots = concurrency;
    this.stopAt = maxMinutes ? Date.now() + maxMinutes * 60_000 : Infinity;
    if (existsSync(this.gamesFile)) {
      for (const l of readFileSync(this.gamesFile, "utf8").split("\n")) {
        if (!l.trim()) continue;
        const g = JSON.parse(l) as GameLine;
        this.results.set(g.id, g);
      }
    }
    this.state = existsSync(this.stateFile)
      ? (JSON.parse(readFileSync(this.stateFile, "utf8")) as RunState)
      : { v: 1, build: engine.build, base: [...LADDER], rows: {}, crossDone: false };
    if (this.state.build !== engine.build) throw new Error(`${this.stateFile} was made with ${this.state.build}, the engine is ${engine.build}`);
    if (!Array.isArray(this.state.base)) throw new Error(`${this.stateFile} has no base ladder`);
    this.base = new Map(this.state.base.map((r) => [r.elo, r]));
    if (LADDER.some((r) => !this.base.has(r.elo))) throw new Error(`${this.stateFile} was made for another ladder`);
    for (const r of LADDER) this.state.rows[r.elo] ??= { t: 0, rounds: 0, history: [], settled: r.elo === ANCHOR };
  }

  save() {
    writeFileSync(this.stateFile, `${JSON.stringify(this.state, null, 1)}\n`);
  }

  rowOf = (elo: number): LadderRow => tunedRow(this.base.get(elo)!, this.state.rows[elo]!.t, this.eloFloor);

  /** Every recorded game whose rows still have the knobs it was played with. */
  currentOutcomes(): Outcome[] {
    const out: Outcome[] = [];
    for (const pair of schedulePairs()) {
      for (const g of pairGames(pair, this.openings, this.rowOf)) {
        const r = this.results.get(g.id);
        if (r) out.push({ white: r.white, black: r.black, score: r.score });
      }
    }
    return out;
  }

  timeUp() {
    return this.stopping || Date.now() >= this.stopAt;
  }

  private async acquire(): Promise<ThreadSlot> {
    for (;;) {
      const free = this.idle.pop();
      if (free) return free;
      if (this.started < this.slots) {
        this.started++;
        return new ThreadSlot(this.engine.glue);
      }
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  private release(slot: ThreadSlot) {
    if (slot.dead) this.started--;
    else this.idle.push(slot);
    this.waiters.shift()?.();
  }

  close() {
    for (const slot of this.idle) slot.close();
    this.idle = [];
  }

  /** Plays the missing games of a list on the shared engine slots; returns false when the time budget stopped it. */
  async play(games: ScheduledGame[]): Promise<boolean> {
    const todo = games.filter((g) => !this.results.has(g.id));
    let next = 0;
    let failures = 0;
    const worker = async () => {
      while (next < todo.length && !this.timeUp()) {
        const g = todo[next++]!;
        const slot = await this.acquire();
        const t0 = Date.now();
        try {
          const rec = await slot.play({ ref: g.id, startFen: g.opening.fen, white: this.rowOf(g.white), black: this.rowOf(g.black) });
          const line: GameLine = {
            id: g.id,
            pair: g.pair,
            white: g.white,
            black: g.black,
            opening: g.opening.id,
            rep: g.rep,
            score: rec.score,
            reason: rec.reason,
            plies: rec.plies,
            capped: rec.capped,
            ms: Date.now() - t0,
            moves: rec.moves.join(" "),
            at: new Date().toISOString(),
          };
          appendFileSync(this.gamesFile, `${JSON.stringify(line)}\n`);
          this.results.set(g.id, line);
          const done = games.filter((x) => this.results.has(x.id)).length;
          console.log(`${g.pair} ${done}/${games.length} ${g.opening.id} w${g.white} ${line.score} ${line.reason} ${line.plies}p ${line.ms}ms`);
          this.release(slot);
        } catch (err) {
          failures++;
          console.error(`${g.id}: ${err instanceof Error ? err.message : String(err)} (engines restarted)`);
          this.release(slot);
          if (failures > 20) throw new Error("too many engine failures");
          todo.push(g);
        }
      }
    };
    await Promise.all(Array.from({ length: this.slots }, worker));
    return games.every((g) => this.results.has(g.id));
  }

  /** Settles one row against its inward neighbour: measure, tune, replay its link, at most MAX_TUNING_ROUNDS times. */
  async settle(elo: number): Promise<boolean> {
    const st = this.state.rows[elo]!;
    const inward = inwardOf(elo);
    const kind = kindOf(this.base.get(elo)!);
    const inner = this.state.rows[inward]!;
    const sameKind = kindOf(this.base.get(inward)!) === kind;
    // The ladder's rows were spaced together, so a row starts from its settled inward neighbour's offset, and tunes on
    // that neighbour's measured slope until it has two measurements of its own.
    if (st.history.length === 0 && st.rounds === 0 && sameKind && inner.settled && st.t !== inner.t) {
      st.t = inner.t;
      this.save();
      console.log(`row ${elo}: starts from row ${inward}'s offset t=${st.t} → ${JSON.stringify(this.rowOf(elo))}`);
    }
    const slopeHint = sameKind ? secant(inner.history, kind) : null;
    while (!st.settled) {
      const pair = schedulePairs().find((p) => p.kind === "adjacent" && p.a === Math.min(elo, inward) && p.b === Math.max(elo, inward))!;
      if (!(await this.play(pairGames(pair, this.openings, this.rowOf)))) return false;
      const fit = fitElo(this.currentOutcomes()).get(elo);
      if (!fit) throw new Error(`no estimate for ${elo} after its link`);
      st.history.push({ t: st.t, measured: Math.round(fit.measured), ci95: Math.round(fit.ci95), games: fit.games });
      const miss = Math.abs(fit.measured - elo) > TOLERANCE;
      console.log(`row ${elo}: measured ${fit.measured.toFixed(0)} ± ${fit.ci95.toFixed(0)} at t=${st.t} (round ${st.rounds})${miss ? "" : " on target"}`);
      if (!miss || st.rounds >= MAX_TUNING_ROUNDS) st.settled = true;
      else {
        st.t = nextT(st.history, elo, kind, slopeHint);
        st.rounds++;
        console.log(`row ${elo}: tuned to t=${st.t} → ${JSON.stringify(this.rowOf(elo))}`);
      }
      this.save();
    }
    return true;
  }

  async run(): Promise<boolean> {
    const branchDone = await Promise.all(
      branches().map(async (rows) => {
        for (const elo of rows) if (!(await this.settle(elo))) return false;
        return true;
      }),
    );
    if (!branchDone.every(Boolean)) return false;
    if (!this.state.crossDone) {
      const cross = schedulePairs()
        .filter((p) => p.kind === "cross")
        .flatMap((p) => pairGames(p, this.openings, this.rowOf));
      if (!(await this.play(cross))) return false;
      this.state.crossDone = true;
      this.save();
    }
    return this.globalPasses();
  }

  /**
   * The cross-checks can move a row the chain had settled. While the global fit puts a row more than ±75 off and it
   * has tuning rounds left, the worst such row is retuned and every pair it plays in is replayed (one row per pass,
   * since neighbours share games), at most MAX_GLOBAL_PASSES times.
   */
  async globalPasses(): Promise<boolean> {
    for (;;) {
      const involving = (elo: number) =>
        schedulePairs()
          .filter((p) => p.a === elo || p.b === elo)
          .flatMap((p) => pairGames(p, this.openings, this.rowOf));
      // A pass whose replay was interrupted resumes first.
      const pending = LADDER.map((r) => r.elo).filter((e) => involving(e).some((g) => !this.results.has(g.id)));
      for (const elo of pending) if (!(await this.play(involving(elo)))) return false;
      const fit = fitElo(this.currentOutcomes());
      const passes = this.state.globalPasses ?? 0;
      const worst = LADDER.map((r) => r.elo)
        .filter((e) => e !== ANCHOR && fit.has(e) && this.state.rows[e]!.rounds < MAX_TUNING_ROUNDS)
        .map((e) => ({ e, miss: Math.abs(fit.get(e)!.measured - e) }))
        .filter((x) => x.miss > TOLERANCE)
        .sort((x, y) => y.miss - x.miss)[0];
      if (!worst || passes >= MAX_GLOBAL_PASSES) return true;
      const st = this.state.rows[worst.e]!;
      const f = fit.get(worst.e)!;
      const kind = kindOf(this.base.get(worst.e)!);
      st.history.push({ t: st.t, measured: Math.round(f.measured), ci95: Math.round(f.ci95), games: f.games });
      st.t = nextT(st.history, worst.e, kind);
      st.rounds++;
      this.state.globalPasses = passes + 1;
      this.save();
      console.log(`row ${worst.e}: global fit ${f.measured.toFixed(0)} ± ${f.ci95.toFixed(0)}; pass ${passes + 1} retunes it to t=${st.t} → ${JSON.stringify(this.rowOf(worst.e))}`);
      if (!(await this.play(involving(worst.e)))) return false;
    }
  }
}

// ── Report ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface CalibrationRow {
  shown: number;
  /** Fitted Elo (null when the row has no games connected to the anchor). */
  measured: number | null;
  ci95: number | null;
  games: number;
  /** Settled and within ±75 of `shown`. */
  calibrated: boolean;
  /** The knobs the games were played with (what strength.ts ships for a calibrated row). */
  row: LadderRow;
}

export interface CalibrationFile {
  build: string;
  date: string;
  rows: CalibrationRow[];
}

export function calibrationRows(
  fit: Map<number, RowFit>,
  rowOf: (elo: number) => LadderRow,
  settled: (elo: number) => boolean,
): CalibrationRow[] {
  return LADDER.map((base) => {
    const f = fit.get(base.elo);
    const measured = f ? Math.round(f.measured) : null;
    return {
      shown: base.elo,
      measured,
      ci95: f ? Math.round(f.ci95) : null,
      games: f?.games ?? 0,
      calibrated: measured !== null && settled(base.elo) && Math.abs(measured - base.elo) <= TOLERANCE,
      row: rowOf(base.elo),
    };
  });
}

function report(run: Run, write: boolean) {
  const outcomes = run.currentOutcomes();
  const fit = fitElo(outcomes);
  const settledRows = new Set(Object.entries(run.state.rows).filter(([, s]) => s.settled).map(([e]) => Number(e)));
  // The anchor counts as settled once one of its links is complete.
  const linkDone = (a: number, b: number) =>
    pairGames(schedulePairs().find((p) => p.a === a && p.b === b)!, run.openings, run.rowOf).every((g) => run.results.has(g.id));
  if (!(linkDone(1200, ANCHOR) || linkDone(ANCHOR, 1600))) settledRows.delete(ANCHOR);
  const rows = calibrationRows(fit, run.rowOf, (e) => settledRows.has(e));
  console.log(`build ${run.engine.build}; ${outcomes.length} current games (${run.results.size} recorded)`);
  console.log("shown  measured  ci95  games  calibrated  rounds  knobs");
  for (const r of rows) {
    const st = run.state.rows[r.shown]!;
    console.log(
      `${String(r.shown).padStart(5)}  ${String(r.measured ?? "-").padStart(8)}  ${String(r.ci95 ?? "-").padStart(4)}  ${String(r.games).padStart(5)}  ${String(r.calibrated).padStart(10)}  ${String(st.rounds).padStart(6)}  ${JSON.stringify(r.row)}`,
    );
  }
  const byReason = new Map<string, number>();
  let capped = 0;
  for (const g of run.results.values()) {
    byReason.set(g.reason, (byReason.get(g.reason) ?? 0) + 1);
    capped += g.capped;
  }
  console.log(`endings: ${[...byReason].map(([k, v]) => `${k} ${v}`).join(", ")}; searches stopped by the 3 s cap: ${capped}`);
  if (write) {
    const file: CalibrationFile = { build: run.engine.build, date: new Date().toISOString().slice(0, 10), rows };
    writeFileSync(CALIBRATION_PATH, `${JSON.stringify(file, null, 2)}\n`);
    console.log(`wrote ${path.relative(REPO, CALIBRATION_PATH)}`);
  }
}

// ── Openings check ──────────────────────────────────────────────────────────────────────────────────────────────

async function checkOpenings(enginePath: string | undefined, depth: number) {
  const openings = loadOpenings();
  const epds = new Set(openings.map((o) => o.epd));
  const problems: string[] = [];
  if (openings.length !== 50) problems.push(`${openings.length} openings, expected 50`);
  if (epds.size !== openings.length) problems.push("duplicate positions");
  for (const o of openings) if (o.ce === null || Math.abs(o.ce) > 50) problems.push(`${o.id}: recorded ce ${o.ce}`);
  if (enginePath) {
    const child = spawn(enginePath, [], { stdio: ["pipe", "pipe", "ignore"] });
    const rl = createInterface({ input: child.stdout });
    let sink: ((l: string) => void) | null = null;
    rl.on("line", (l) => sink?.(l));
    const until = (re: RegExp, cmds: string[]) =>
      new Promise<string[]>((resolve) => {
        const seen: string[] = [];
        sink = (l) => {
          seen.push(l);
          if (re.test(l)) resolve(seen);
        };
        for (const c of cmds) child.stdin.write(`${c}\n`);
      });
    await until(/^uciok/, ["uci"]);
    await until(/^readyok/, ["setoption name Threads value 4", "setoption name Hash value 128", "isready"]);
    for (const o of openings) {
      const seen = await until(/^bestmove/, ["ucinewgame", `position fen ${o.fen}`, `go depth ${depth}`]);
      const last = seen
        .map(parseInfoLine)
        .filter((x): x is NonNullable<typeof x> => x !== null && !x.bound && x.multipv === 1)
        .at(-1);
      const cp = last ? lineCp(last) : null;
      console.log(`${o.id} ${String(cp).padStart(6)} ${o.name}`);
      if (cp === null || Math.abs(cp) > 50) problems.push(`${o.id}: engine says ${cp}`);
    }
    child.stdin.write("quit\n");
  }
  if (problems.length) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
  console.log(`openings: ${openings.length} legal, distinct, |ce| <= 50${enginePath ? ` (re-checked at depth ${depth})` : ""}`);
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────────────────────────

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      concurrency: { type: "string", default: "4" },
      "max-minutes": { type: "string" },
      write: { type: "boolean", default: false },
      engine: { type: "string" },
      depth: { type: "string", default: "22" },
    },
  });
  const cmd = positionals[0];
  if (cmd === "check-openings") return checkOpenings(values.engine, Number(values.depth));
  if (cmd !== "run" && cmd !== "report") {
    console.error("usage: calibrate-bots.ts run|report --out <dir> | check-openings [--engine <uci binary>]");
    process.exit(2);
  }
  if (!values.out) throw new Error("--out <dir> is required (results stay outside the repository)");
  const out = path.resolve(values.out);
  if (out === REPO || out.startsWith(`${REPO}${path.sep}`)) throw new Error("--out must be outside the repository");
  const concurrency = Math.max(1, Number(values.concurrency));
  const maxMinutes = values["max-minutes"] ? Number(values["max-minutes"]) : null;
  const run = new Run(out, shippedEngine(), loadOpenings(), concurrency, maxMinutes);
  // The UCI_Elo floor clamps tuned limit-strength rows, so it is known before any game is scheduled.
  const probe = await WasmEngine.start(run.engine.glue);
  run.eloFloor = probe.eloFloor;
  probe.close();
  if (cmd === "report") return report(run, values.write);
  const stop = () => {
    if (!run.stopping) console.log("stopping after the games in flight …");
    run.stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  console.log(`calibrating ${run.engine.build}: ${concurrency} slots, results in ${out}`);
  const finished = await run.run();
  run.close();
  run.save();
  console.log(finished ? "calibration schedule complete" : "stopped; run again to resume");
  report(run, false);
}

const slotData = workerData as { calibrateSlot?: string } | null;
if (!isMainThread && typeof slotData?.calibrateSlot === "string") serveSlot(slotData.calibrateSlot);

const invokedDirectly = isMainThread && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().then(
    () => process.exit(0),
    (err) => {
      console.error(`calibrate-bots: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}
