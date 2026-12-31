// The verifier's view of the facts (phase-07 plan §8.4 "Reference-position resolution"): the scope a sentence is
// checked against, compiled once into an index of every known move (game, stored engine lines, tool lines, the
// what-if), the position evals, and the board-relation helpers V4–V6 use.
//
// A scope names positions only through lines: the game's own moves are a `game` line from the game's start FEN, a
// stored or pass-2 PV is an `engine` line from the position it was searched in, a tool result is a `tool` line,
// and the what-if is a `whatif` line from the asked position. Every line is replayed once with chess.js when the
// scope is compiled; a move that is not legal ends its line there (a stale line proves nothing).
//
// Pure: chess.js only. The compiled scope caches chess.js results per (FEN, SAN), so verifying the sentences of one
// answer replays nothing twice.

import { Chess, type Move, type Square } from "chess.js";
import { epdOf, materialBalance, PIECE_VALUE, type PieceType } from "../board";
import type { Color } from "../codec";

export type LineSource = "game" | "engine" | "tool" | "whatif";

/** One line of moves the facts vouch for. */
export interface ScopeLine {
  source: LineSource;
  /** The position the line starts from. */
  fen: string;
  /** The moves, UCI from `fen`. */
  uci: readonly string[];
  /** Stored eval (White POV) of `fen`, when known. */
  startEval?: number | null;
  /** Stored eval (White POV) after each move, index-aligned with `uci` (null = unknown). */
  evalsAfter?: readonly (number | null)[];
  /** The line's own score (an engine or tool PV): the eval after its first move, which V3 also accepts for it. */
  lineEval?: number | null;
  /** JudgementCode per move (game lines), index-aligned with `uci`. */
  judgements?: readonly number[];
  /** Absolute ply of `fen` (2 · (fullmove − 1) + side); read from the FEN when absent. */
  startPly?: number;
  /** A label for messages ("game", "pv:36", "tool:1"). */
  id?: string;
}

/** A motif the facts packet names (§8.2): V5 and V6 accept it as a fact. */
export interface MotifFact {
  code: "hangingPiece" | "fork" | "pin" | "mateThreat" | "materialSwing" | "missedMate";
  /** The square of the piece the motif is about (the loose piece, the forking piece, the pinned piece). */
  square?: string;
  /** materialSwing: the material the mover gains (pawns) within 4 plies. */
  gain?: number;
  /** The move the motif is about (UCI from the asked position): a materialSwing counts for that move only. */
  uci?: string;
}

/**
 * What a sentence may claim (§8.4 `scope`). `askedFen` is the position the question is about; `lines` carry every
 * move and eval the facts name. `allowedMoves` (SAN) adds moves that are named by the facts outside any line;
 * every line move is allowed already.
 */
export interface VerifyScope {
  askedFen: string;
  userColor: Color;
  lines: readonly ScopeLine[];
  allowedMoves?: readonly string[];
  allowedOpenings: readonly string[];
  /** Extra position evals (tool `analyse_position` results), White POV. */
  positionEvals?: readonly { fen: string; eval: number }[];
  /** The what-if move (UCI, from askedFen): always allowed by V1. Its line should also be a `whatif` line. */
  whatIfUci?: string | null;
  /** JudgementCode of the move played in askedFen (V7's default when a sentence names no move). */
  askedJudgement?: number | null;
  motifs?: readonly MotifFact[];
  /** The system prompt's canary (V11 fails it anywhere). */
  canary?: string | null;
  /**
   * FIX-C: the move(s) that decided the game(s) in scope (P3's `decisivePly`: the member's point of no return in a
   * lost game, or the opponent's in a won one), as the position before the move and its UCI. Empty: no move decided
   * the game (a draw, a loss on time in a holdable position). Absent: no story facts, so every story claim fails.
   */
  decisive?: readonly { fen: string; uci: string }[];
  /** FIX-C: the move(s) the game turned on (P3's worst key moment); "the game turned on X" names one of them or a decisive move. */
  turning?: readonly { fen: string; uci: string }[];
  /** FIX-C: how the game(s) in scope ended (GameEndMethod), for "lost on time" claims. */
  endMethods?: readonly (string | null)[];
  /** FIX-C: how the game(s) in scope ended, from the member's side, for "your opponent abandoned" claims (V13). */
  endings?: readonly { method: string | null; result: "win" | "loss" | "draw" | null; userColor: "w" | "b" }[];
  /** FIX-C round 5: the moves the question names ("where I missed 12.Qg5+"), keys without check marks. */
  questionMoves?: readonly string[];
  /**
   * Coach catalogue: names from our own tables (P6 weakness themes, week-plan labels, the bank's top theme) that a
   * sentence may quote as names: "hanging pieces" there is a theme's name, not a claim about a piece. Masked before
   * the claims are read.
   */
  labels?: readonly string[];
}

/** One move of a compiled line. */
export interface Occurrence {
  line: number;
  /** Index of the move in its line. */
  k: number;
  source: LineSource;
  fenBefore: string;
  fenAfter: string;
  san: string;
  /** SAN without check marks: the key V1 compares. */
  key: string;
  uci: string;
  piece: PieceType;
  from: string;
  to: string;
  color: Color;
  captured: PieceType | null;
  /** Absolute ply of the position before the move. */
  absPly: number;
  evalAfter: number | null;
  judgement: number | null;
}

export interface CompiledLine {
  source: LineSource;
  id: string;
  startFen: string;
  startPly: number;
  startEval: number | null;
  lineEval: number | null;
  moves: Occurrence[];
}

/** A move resolved in a position. */
export interface ResolvedMove {
  fenBefore: string;
  fenAfter: string;
  san: string;
  key: string;
  uci: string;
  piece: PieceType;
  from: string;
  to: string;
  color: Color;
  captured: PieceType | null;
  absPly: number;
}

export interface CompiledScope {
  scope: VerifyScope;
  lines: CompiledLine[];
  occurrences: Occurrence[];
  byKey: Map<string, Occurrence[]>;
  byAbsPly: Map<number, Occurrence[]>;
  /** SAN keys V1 accepts unnumbered (allowedMoves, engine/tool/what-if line moves, the what-if). */
  allowed: Set<string>;
  /** Stored evals by EPD (several when the facts disagree; V3/V9 accept any). */
  evalByEpd: Map<string, number[]>;
  whatIf: ResolvedMove | null;
  /** Positions of the what-if line (after each of its moves). */
  whatIfFens: string[];
  sanCache: Map<string, ResolvedMove | null>;
  /** Static-exchange gains already computed for this scope (V6). */
  materialCache: Map<string, number | null>;
}

/** SAN without check and mate marks. */
export function sanKey(san: string): string {
  return san.replace(/[+#]+$/, "");
}

/** Absolute ply of a FEN: 2 · (fullmove − 1) + (Black to move ? 1 : 0). */
export function absPlyOfFen(fen: string): number {
  const parts = fen.trim().split(/\s+/);
  const full = Number(parts[5] ?? "1");
  return 2 * ((Number.isInteger(full) && full > 0 ? full : 1) - 1) + (parts[1] === "b" ? 1 : 0);
}

/** "19." / "19…" and the side to move for an absolute ply. */
export function numberOfAbsPly(absPly: number): { n: number; side: Color } {
  return { n: Math.floor(absPly / 2) + 1, side: absPly % 2 === 0 ? "w" : "b" };
}

function toResolved(m: Move, fenBefore: string, absPly: number): ResolvedMove {
  return {
    fenBefore,
    fenAfter: m.after,
    san: m.san,
    key: sanKey(m.san),
    uci: `${m.from}${m.to}${m.promotion ?? ""}`,
    piece: m.piece as PieceType,
    from: m.from,
    to: m.to,
    color: m.color as Color,
    captured: m.isEnPassant() ? "p" : ((m.captured as PieceType | undefined) ?? null),
    absPly,
  };
}

/** Plays a UCI move; null when it is not legal (or the FEN is not valid). */
export function playUci(fen: string, uci: string): ResolvedMove | null {
  try {
    const chess = new Chess(fen);
    const m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    return toResolved(m, fen, absPlyOfFen(fen));
  } catch {
    return null;
  }
}

/** Plays a SAN (chess.js permissive parsing: "Rf5" for "Rxf5", "Nc3d5"); null when it is not legal. */
export function playSan(fen: string, san: string): ResolvedMove | null {
  try {
    const chess = new Chess(fen);
    const m = chess.move(san);
    return toResolved(m, fen, absPlyOfFen(fen));
  } catch {
    return null;
  }
}

/** `playSan` through the scope's cache. */
export function resolveSan(c: CompiledScope, fen: string, san: string): ResolvedMove | null {
  const k = `${fen}|${san}`;
  if (c.sanCache.has(k)) return c.sanCache.get(k) ?? null;
  const r = playSan(fen, san);
  c.sanCache.set(k, r);
  return r;
}

function pushMap<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
}

function addEval(c: { evalByEpd: Map<string, number[]> }, fen: string, e: number | null | undefined): void {
  if (e === null || e === undefined || !Number.isFinite(e)) return;
  let epd: string;
  try {
    epd = epdOf(fen);
  } catch {
    return;
  }
  const list = c.evalByEpd.get(epd);
  if (!list) c.evalByEpd.set(epd, [e]);
  else if (!list.includes(e)) list.push(e);
}

/** Compiles a scope (replays every line once). */
export function compileScope(scope: VerifyScope): CompiledScope {
  const c: CompiledScope = {
    scope,
    lines: [],
    occurrences: [],
    byKey: new Map(),
    byAbsPly: new Map(),
    allowed: new Set((scope.allowedMoves ?? []).map(sanKey)),
    evalByEpd: new Map(),
    whatIf: null,
    whatIfFens: [],
    sanCache: new Map(),
    materialCache: new Map(),
  };
  scope.lines.forEach((line, li) => {
    let chess: Chess;
    try {
      chess = new Chess(line.fen);
    } catch {
      return;
    }
    const startPly = line.startPly ?? absPlyOfFen(line.fen);
    const compiled: CompiledLine = {
      source: line.source,
      id: line.id ?? `${line.source}:${li}`,
      startFen: line.fen,
      startPly,
      startEval: line.startEval ?? null,
      lineEval: line.lineEval ?? null,
      moves: [],
    };
    addEval(c, line.fen, line.startEval);
    for (let k = 0; k < line.uci.length; k++) {
      const uci = line.uci[k] as string;
      const before = chess.fen();
      let m: Move;
      try {
        m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      } catch {
        break;
      }
      const r = toResolved(m, before, startPly + k);
      const occ: Occurrence = {
        ...r,
        line: c.lines.length,
        k,
        source: line.source,
        evalAfter: line.evalsAfter?.[k] ?? null,
        judgement: line.judgements?.[k] ?? null,
      };
      compiled.moves.push(occ);
      c.occurrences.push(occ);
      pushMap(c.byKey, occ.key, occ);
      pushMap(c.byAbsPly, occ.absPly, occ);
      // The game's own moves are allowed only through `allowedMoves` (the turn's ±4 plies and key moments, §8.2) or
      // by number; every engine, tool and what-if move is allowed.
      if (line.source !== "game") c.allowed.add(occ.key);
      addEval(c, occ.fenAfter, occ.evalAfter);
      if (line.source === "whatif") c.whatIfFens.push(occ.fenAfter);
    }
    c.lines.push(compiled);
  });
  for (const p of scope.positionEvals ?? []) addEval(c, p.fen, p.eval);
  if (scope.whatIfUci) {
    c.whatIf = playUci(scope.askedFen, scope.whatIfUci);
    if (c.whatIf) {
      c.allowed.add(c.whatIf.key);
      if (!c.whatIfFens.includes(c.whatIf.fenAfter)) c.whatIfFens.unshift(c.whatIf.fenAfter);
    }
  }
  return c;
}

const compiledCache = new WeakMap<VerifyScope, CompiledScope>();

/** The compiled form of a scope, cached per scope object. */
export function compiled(scope: VerifyScope): CompiledScope {
  let c = compiledCache.get(scope);
  if (!c) {
    c = compileScope(scope);
    compiledCache.set(scope, c);
  }
  return c;
}

/** Stored evals known for a position (by EPD). */
export function evalsOf(c: CompiledScope, fen: string): number[] {
  try {
    return c.evalByEpd.get(epdOf(fen)) ?? [];
  } catch {
    return [];
  }
}

/** Every occurrence of the same move (same position, same UCI). */
export function occurrencesOf(c: CompiledScope, m: ResolvedMove): Occurrence[] {
  const epd = epdOf(m.fenBefore);
  return (c.byKey.get(m.key) ?? []).filter((o) => o.uci === m.uci && epdOf(o.fenBefore) === epd);
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Board relations (V4, V5) and material (V6)                                                                   */
/* ------------------------------------------------------------------------------------------------------------ */

export interface BoardPiece {
  type: PieceType;
  color: Color;
}

/** The piece on a square, or null. */
export function pieceAt(fen: string, sq: string): BoardPiece | null {
  try {
    const p = new Chess(fen).get(sq as Square);
    return p ? { type: p.type as PieceType, color: p.color as Color } : null;
  } catch {
    return null;
  }
}

/** Squares of `color`'s pieces that attack `sq` (chess.js geometry: pins ignored, as a defender count is). */
export function attackersOf(fen: string, sq: string, color: Color): string[] {
  try {
    return new Chess(fen).attackers(sq as Square, color);
  } catch {
    return [];
  }
}

const other = (c: Color): Color => (c === "w" ? "b" : "w");

/** Defenders of the piece on `sq` (its own colour's attackers of the square). Empty for an empty square. */
export function defendersOf(fen: string, sq: string): string[] {
  const p = pieceAt(fen, sq);
  return p ? attackersOf(fen, sq, p.color) : [];
}

/** True when `b` lies on the line from `a` to `c` (a rank, file or diagonal), strictly after `a`, up to and including `c`. */
function onSegment(a: string, b: string, c: string): boolean {
  if (b === c) return true;
  const [af, ar, bf, br, cf, cr] = [fileOf(a), rankOf(a), fileOf(b), rankOf(b), fileOf(c), rankOf(c)];
  const df = Math.sign(cf - af);
  const dr = Math.sign(cr - ar);
  if (!(cf - af === 0 || cr - ar === 0 || Math.abs(cf - af) === Math.abs(cr - ar)) || (df === 0 && dr === 0)) return false;
  for (let f = af + df, r = ar + dr; f !== cf || r !== cr; f += df, r += dr) if (f === bf && r === br) return true;
  return false;
}

/**
 * FIX-C: the pieces of `color` that really guard `sq` (a recapture there would be legal): chess.js's attackers minus a
 * piece pinned to its own king off the line to `sq` (it cannot move there), plus x-ray defenders lined up behind an
 * attacker of the same colour on the same line (a battery: R behind R, Q behind B), which recapture in turn.
 */
export function guardsOf(fen: string, sq: string, color: Color): string[] {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  const direct = chess.attackers(sq as Square, color) as string[];
  const pins = pinsIn(fen).filter((p) => p.absolute);
  const real = direct.filter((d) => {
    const pin = pins.find((p) => p.pinned === d);
    return !pin || onSegment(pin.behind, sq, pin.pinner);
  });
  const out = [...real];
  // X-ray batteries: walk outward from `sq` through sliders of `color` that guard it along the same line.
  for (const [df, dr] of [...ROOK_DIRS, ...BISHOP_DIRS]) {
    let f = fileOf(sq) + df;
    let r = rankOf(sq) + dr;
    let front = false;
    while (f >= 0 && f < 8 && r >= 0 && r < 8) {
      const at = sqName(f, r);
      const p = chess.get(at as Square);
      if (p) {
        if (p.color !== color || !["q", "r", "b"].includes(p.type) || !slidesAlong(p.type as PieceType, -df, -dr)) break;
        if (!front) {
          if (!real.includes(at)) break;
          front = true;
        } else if (!out.includes(at)) out.push(at);
      }
      f += df;
      r += dr;
    }
  }
  return out;
}

/**
 * Hanging (§8.4 V5): the piece is attacked and either undefended or attacked by a lower-value piece. Kings never
 * hang.
 */
export function isHanging(fen: string, sq: string): boolean {
  const p = pieceAt(fen, sq);
  if (!p || p.type === "k") return false;
  const attackers = attackersOf(fen, sq, other(p.color));
  if (attackers.length === 0) return false;
  if (attackersOf(fen, sq, p.color).length === 0) return true;
  const chess = new Chess(fen);
  const cheapest = Math.min(...attackers.map((a) => PIECE_VALUE[(chess.get(a as Square)?.type ?? "k") as PieceType]));
  return cheapest < PIECE_VALUE[p.type];
}

/** Undefended: no piece of its own colour attacks its square. Kings never count. */
export function isUndefended(fen: string, sq: string): boolean {
  const p = pieceAt(fen, sq);
  if (!p || p.type === "k") return false;
  return attackersOf(fen, sq, p.color).length === 0;
}

const FILES = "abcdefgh";
const fileOf = (sq: string) => FILES.indexOf(sq[0] as string);
const rankOf = (sq: string) => Number(sq[1]) - 1;
const sqName = (f: number, r: number) => `${FILES[f]}${r + 1}`;

const ROOK_DIRS: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const BISHOP_DIRS: readonly [number, number][] = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

function slidesAlong(type: PieceType, df: number, dr: number): boolean {
  const straight = df === 0 || dr === 0;
  return type === "q" || (type === "r" && straight) || (type === "b" && !straight);
}

/** A pin of the piece on `sq`: the pinning slider's square and whether the piece behind is the king (absolute). */
export interface Pin {
  pinner: string;
  pinned: string;
  behind: string;
  absolute: boolean;
}

/**
 * Every pin in a position (§8.4 V5): an enemy slider, the pinned piece, then (with only empty squares between) the
 * pinned side's king (absolute) or queen (relative; the pinned piece must be worth less than the queen). With
 * `behindRook`, a relative pin to a rook counts too (the pinned piece must be worth less than the rook): the
 * verifier's reading of "pins the pawn on b4 to the rook"; motif detection keeps the plan's narrower set.
 */
export function pinsIn(fen: string, opts: { behindRook?: boolean } = {}): Pin[] {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  const out: Pin[] = [];
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || !["q", "r", "b"].includes(cell.type)) continue;
      const pinnerColor = cell.color as Color;
      for (const [df, dr] of [...ROOK_DIRS, ...BISHOP_DIRS]) {
        if (!slidesAlong(cell.type as PieceType, df, dr)) continue;
        let f = fileOf(cell.square) + df;
        let r = rankOf(cell.square) + dr;
        let first: { sq: string; type: PieceType; color: Color } | null = null;
        while (f >= 0 && f < 8 && r >= 0 && r < 8) {
          const sq = sqName(f, r);
          const p = chess.get(sq as Square);
          if (p) {
            if (!first) {
              if (p.color === pinnerColor) break;
              first = { sq, type: p.type as PieceType, color: p.color as Color };
            } else {
              const relative =
                (p.type === "q" && PIECE_VALUE[first.type] < 9) || (opts.behindRook === true && p.type === "r" && PIECE_VALUE[first.type] < 5);
              if (p.color === first.color && (p.type === "k" || relative)) {
                out.push({ pinner: cell.square, pinned: first.sq, behind: sq, absolute: p.type === "k" });
              }
              break;
            }
          }
          f += df;
          r += dr;
        }
      }
    }
  }
  return out;
}

/**
 * Skewers by the slider on `sq` (S1, verify-3): along one of its lines the first piece is an enemy king or a piece
 * worth more than the enemy piece right behind it (only empty squares between). Returns the front and back squares.
 */
export function skewersFrom(fen: string, sq: string): { front: string; back: string; frontType: PieceType; backType: PieceType }[] {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  const p = chess.get(sq as Square);
  if (!p || !["q", "r", "b"].includes(p.type)) return [];
  const out: { front: string; back: string; frontType: PieceType; backType: PieceType }[] = [];
  for (const [df, dr] of [...ROOK_DIRS, ...BISHOP_DIRS]) {
    if (!slidesAlong(p.type as PieceType, df, dr)) continue;
    let f = fileOf(sq) + df;
    let r = rankOf(sq) + dr;
    let front: { sq: string; type: PieceType } | null = null;
    while (f >= 0 && f < 8 && r >= 0 && r < 8) {
      const at = sqName(f, r);
      const q = chess.get(at as Square);
      if (q) {
        if (q.color === p.color) break;
        if (!front) {
          front = { sq: at, type: q.type as PieceType };
        } else {
          if (q.type !== "k" && (front.type === "k" || PIECE_VALUE[front.type] > PIECE_VALUE[q.type as PieceType])) {
            out.push({ front: front.sq, back: at, frontType: front.type, backType: q.type as PieceType });
          }
          break;
        }
      }
      f += df;
      r += dr;
    }
  }
  return out;
}

/**
 * Fork targets of the piece on `sq` (§8.2 motif rules): the enemy pieces it attacks that are worth 3 or more, plus
 * the king. A fork is at least 2 targets, or the king and one more.
 */
export function forkTargets(fen: string, sq: string): string[] {
  const p = pieceAt(fen, sq);
  if (!p) return [];
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || cell.color === p.color) continue;
      if (cell.type !== "k" && PIECE_VALUE[cell.type as PieceType] < 3) continue;
      if (chess.attackers(cell.square, p.color).includes(sq as Square)) out.push(cell.square);
    }
  }
  return out;
}

export function isFork(fen: string, sq: string): boolean {
  return forkTargets(fen, sq).length >= 2;
}

/**
 * The material change for `side` along a line from `fen` after each of its first `maxPlies` moves (pawns:
 * P 1, N/B 3, R 5, Q 9). Stops at the first illegal move.
 */
export function materialDeltas(fen: string, uci: readonly string[], side: Color, maxPlies = 4): number[] {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  const base = materialBalance(fen, side);
  const out: number[] = [];
  for (const m of uci.slice(0, maxPlies)) {
    try {
      chess.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
    } catch {
      break;
    }
    out.push(materialBalance(chess.fen(), side) - base);
  }
  return out;
}

/* Static exchange (the semantics of see.ts, faster): the least valuable *legal* capture on the square, the reply,
   and each side free to stop. Instead of generating every legal move of the position at each step (see.ts), it
   generates only the moves of the pieces that attack the square, which gives the same captures. */
function seeFast(chess: Chess, sq: Square): number {
  const side = chess.turn();
  let best: Move | null = null;
  for (const from of chess.attackers(sq, side)) {
    for (const m of chess.moves({ square: from as Square, verbose: true })) {
      if (m.to !== sq || !m.captured || m.isEnPassant()) continue;
      if (m.promotion && m.promotion !== "q") continue;
      if (!best || PIECE_VALUE[m.piece as PieceType] < PIECE_VALUE[best.piece as PieceType]) best = m;
    }
  }
  if (!best) return 0;
  const captured = PIECE_VALUE[best.captured as PieceType];
  const promo = best.promotion ? PIECE_VALUE.q - PIECE_VALUE.p : 0;
  chess.move(best);
  const reply = seeFast(chess, sq);
  chess.undo();
  return Math.max(0, captured + promo - reply);
}

/**
 * Net material the side to move wins with `uci` once the exchange on its target square settles (text/facts.ts
 * `exchangeGain`, same values): captured + promotion gain − what the opponent then wins on that square. Null when
 * the move is not legal.
 */
export function exchangeGainFast(fen: string, uci: string): number | null {
  let chess: Chess;
  let m: Move;
  try {
    chess = new Chess(fen);
    m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return null;
  }
  const captured = m.isEnPassant() ? 1 : m.captured ? PIECE_VALUE[m.captured as PieceType] : 0;
  const promo = m.promotion ? PIECE_VALUE[m.promotion as PieceType] - 1 : 0;
  return captured + promo - seeFast(chess, m.to as Square);
}

/**
 * What the side to move wins back by recapturing on `sq` once the exchange there settles (≥ 0; 0 when it should not
 * or cannot recapture). With the capture before it, the settled cost of a reply (text/facts.ts `replyLoss`).
 */
export function recaptureGain(fen: string, sq: string): number {
  try {
    return seeFast(new Chess(fen), sq as Square);
  } catch {
    return 0;
  }
}

/** A cached static-exchange value through the scope (the function is passed in to keep this module light). */
export function cachedNumber(c: CompiledScope, key: string, compute: () => number | null): number | null {
  const k = `n|${key}`;
  if (c.materialCache.has(k)) return c.materialCache.get(k) ?? null;
  const v = compute();
  c.materialCache.set(k, v);
  return v;
}

/** Legal moves of one piece type (optionally one colour) to a target square in a position. */
export function movesTo(fen: string, piece: PieceType, target: string, color: Color | null): ResolvedMove[] {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  if (color && chess.turn() !== color) return [];
  const out: ResolvedMove[] = [];
  for (const from of chess.findPiece({ type: piece, color: chess.turn() })) {
    const r = playUci(fen, `${from}${target}`) ?? playUci(fen, `${from}${target}q`);
    if (r) out.push(r);
  }
  return out;
}
