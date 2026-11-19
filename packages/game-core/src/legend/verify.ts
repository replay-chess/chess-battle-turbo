// Legend position verification (phase-08 plan 8.4). Pure: chess.js 1.4.0 only, no database. Used by ADM-5 (admin
// save), B3 (WEB/scripts/backfill/catalog-keys.ts, the row's own PGN) and B11 (legend-practice-seed.ts, the trusted
// source PGN from WEB/content/positions/sources/<slug>.pgn).
//
// Steps (plan 8.4):
//   1. the FEN loads, has exactly one king per side, and the side NOT to move is not in check;
//   2. startPly = (fullmove − 1) × 2 + (b to move ? 1 : 0);
//   3. `sourcePgn ?? pgn` replays legally; the EPD (FEN fields 1–4) after startPly plies equals the FEN's EPD. A PGN
//      that starts from a set-up position ([SetUp "1"] [FEN …]) must start exactly at the position's EPD instead: it
//      carries no moves before the position, so prefixSans is then null (unknown), never invented;
//   4. prefixSans = the SAN of plies 1..startPly, space-separated;
//   5. legendMoveUci/San = ply startPly + 1 of the PGN (legal at the FEN; equal to a stored value when one exists);
//   6. legendMateMove = the full-move number of the PGN's last ply when it mates, else null;
//   7. a practice position's hero side must be the side to move (the member moves first, as the legend);
//   8. ecoCode / openingName = the deepest `openings` row whose EPD the game passes through (lookup injected);
//   9. with a source PGN, the stored PGN's first startPly plies must equal the source's.
import { Chess, type Move, type Square } from "chess.js";

export type Side = "w" | "b";

export interface VerifyPositionInput {
  fen: string;
  /** The row's stored PGN (B3 verifies with it; B11 compares it with the source). */
  pgn?: string | null;
  /** The legend's side (the side the member plays). */
  heroSide?: Side | null;
  /** In the legend-practice set (practiceOrder set): the hero must be the side to move (step 7). */
  practice?: boolean;
  /** A stored legend move (UCI) that must equal the computed one (step 5). */
  legendMoveUci?: string | null;
  /** The trusted source PGN (B11). When given it is the score that is replayed. */
  sourcePgn?: string | null;
}

/** A book line the game passes through (`openings` row: eco, name, plies). */
export interface OpeningHit {
  eco: string;
  name: string;
  moveCount: number;
}

export interface VerifyDeps {
  /** The deepest opening whose final EPD is `epd`, or null (P3's `openings.epd` lookup). */
  openingAt?: (epd: string) => OpeningHit | null;
}

export interface VerifyComputed {
  sideToMove: Side;
  startPly: number;
  /** null when the score starts at the position (a set-up PGN) or no PGN replays. */
  prefixSans: string | null;
  legendMoveUci: string | null;
  legendMoveSan: string | null;
  legendMateMove: number | null;
  ecoCode: string | null;
  openingName: string | null;
  /** Plies of the replayed score after the position (0 when the game ended at the position). */
  continuationPlies: number;
  /** Where the replayed score starts. */
  scoreStart: "initial" | "setup" | null;
}

export interface VerifyResult {
  ok: boolean;
  issues: string[];
  computed: VerifyComputed;
}

/** FEN fields 1–4 after chess.js normalisation (so an en-passant square chess.js drops never fails the compare). */
export function epdOf(fen: string): string {
  return new Chess(fen).fen().split(" ").slice(0, 4).join(" ");
}

/** Ply number of a FEN: (fullmove − 1) × 2 + (b to move ? 1 : 0). */
export function plyOfFen(fen: string): number {
  const parts = fen.trim().split(/\s+/);
  const full = Number(parts[5] ?? "1");
  return (Math.max(1, Number.isFinite(full) ? full : 1) - 1) * 2 + (parts[1] === "b" ? 1 : 0);
}

/** Full-move number of an absolute ply (ply 1 = White's first move). */
export function moveNumberOfPly(ply: number): number {
  return Math.floor((ply - 1) / 2) + 1;
}

export function uciOf(m: Pick<Move, "from" | "to" | "promotion">): string {
  return `${m.from}${m.to}${m.promotion ? m.promotion.toLowerCase() : ""}`;
}

export interface ReplayedScore {
  /** The FEN the score starts from (the standard start, or its [FEN] header). */
  startFen: string;
  /** Absolute ply number of `startFen` (0 for the standard start). */
  startAbsPly: number;
  moves: Move[];
  /** FEN after each move (index i = after moves[i]). */
  fens: string[];
  setup: boolean;
}

/** Replays a PGN with chess.js (headers, SetUp/FEN, comments and results are handled by `loadPgn`). Throws on an illegal move. */
export function replayPgn(pgn: string): ReplayedScore {
  const game = new Chess();
  game.loadPgn(pgn);
  const headers = game.getHeaders();
  const setup = typeof headers.FEN === "string" && headers.FEN.length > 0;
  const startFen = setup ? new Chess(headers.FEN!).fen() : new Chess().fen();
  const moves = game.history({ verbose: true });
  const fens = moves.map((m) => m.after);
  return { startFen, startAbsPly: setup ? plyOfFen(startFen) : 0, moves, fens, setup };
}

function kingSquares(chess: Chess): Record<Side, Square[]> {
  const out: Record<Side, Square[]> = { w: [], b: [] };
  for (const row of chess.board()) for (const p of row) if (p && p.type === "k") out[p.color].push(p.square);
  return out;
}

/** Step 1 issues for a FEN (empty when it is a legal position). */
export function fenIssues(fen: string): string[] {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch (err) {
    return [`FEN does not load: ${(err as Error).message}`];
  }
  const kings = kingSquares(chess);
  const issues: string[] = [];
  if (kings.w.length !== 1 || kings.b.length !== 1) issues.push("FEN must have exactly one king per side");
  const toMove = chess.turn();
  const other: Side = toMove === "w" ? "b" : "w";
  const otherKing = kings[other][0];
  if (otherKing && chess.isAttacked(otherKing, toMove)) issues.push("The side not to move is in check");
  return issues;
}

export function verifyPosition(input: VerifyPositionInput, deps: VerifyDeps = {}): VerifyResult {
  const issues: string[] = [];
  const computed: VerifyComputed = {
    sideToMove: input.fen.trim().split(/\s+/)[1] === "b" ? "b" : "w",
    startPly: plyOfFen(input.fen),
    prefixSans: null,
    legendMoveUci: null,
    legendMoveSan: null,
    legendMateMove: null,
    ecoCode: null,
    openingName: null,
    continuationPlies: 0,
    scoreStart: null,
  };

  // 1.
  const fenProblems = fenIssues(input.fen);
  issues.push(...fenProblems);
  if (fenProblems.length > 0) return { ok: false, issues, computed };
  const targetEpd = epdOf(input.fen);

  // 7.
  if (input.practice && input.heroSide && input.heroSide !== computed.sideToMove) {
    issues.push(`Hero side ${input.heroSide} is not the side to move (${computed.sideToMove}) in a practice position`);
  }

  // 3.
  const score = input.sourcePgn ?? input.pgn ?? null;
  if (!score || score.trim() === "") {
    issues.push("No PGN to verify against");
    return { ok: false, issues, computed };
  }
  let replayed: ReplayedScore;
  try {
    replayed = replayPgn(score);
  } catch (err) {
    issues.push(`PGN does not replay: ${(err as Error).message}`);
    return { ok: false, issues, computed };
  }
  computed.scoreStart = replayed.setup ? "setup" : "initial";

  // `at` = index into replayed.moves of the legend move (the first ply after the position).
  let at: number;
  if (replayed.setup) {
    if (epdOf(replayed.startFen) !== targetEpd) {
      issues.push(`PGN does not reach the FEN at ply ${computed.startPly}`);
      return { ok: false, issues, computed };
    }
    at = 0;
    computed.prefixSans = null;
  } else {
    const k = computed.startPly;
    const reached = k === 0 ? epdOf(replayed.startFen) : replayed.fens[k - 1] ? epdOf(replayed.fens[k - 1]!) : null;
    if (reached !== targetEpd) {
      issues.push(`PGN does not reach the FEN at ply ${computed.startPly}`);
      return { ok: false, issues, computed };
    }
    at = k;
    // 4.
    computed.prefixSans = replayed.moves.slice(0, k).map((m) => m.san).join(" ");
  }

  // 5.
  const legendMove = replayed.moves[at];
  computed.continuationPlies = replayed.moves.length - at;
  if (legendMove) {
    computed.legendMoveUci = uciOf(legendMove);
    computed.legendMoveSan = legendMove.san;
    const legal = new Chess(input.fen).moves({ verbose: true }).some((m) => uciOf(m) === computed.legendMoveUci);
    if (!legal) issues.push(`Legend move ${computed.legendMoveUci} is not legal in the FEN`);
    if (input.legendMoveUci && input.legendMoveUci.toLowerCase() !== computed.legendMoveUci) {
      issues.push(`Stored legend move ${input.legendMoveUci} is not the next move (${computed.legendMoveUci})`);
    }
  } else {
    issues.push("The PGN ends at the position: there is no legend move");
  }

  // 6.
  const last = replayed.moves[replayed.moves.length - 1];
  if (last && last.san.endsWith("#")) {
    computed.legendMateMove = moveNumberOfPly(replayed.startAbsPly + replayed.moves.length);
  }

  // 8. The deepest book line along the game (both the start and every position after a ply).
  if (deps.openingAt) {
    let best: OpeningHit | null = null;
    for (const fen of [replayed.startFen, ...replayed.fens]) {
      const hit = deps.openingAt(epdOf(fen));
      if (hit && (!best || hit.moveCount > best.moveCount)) best = hit;
    }
    if (best) {
      computed.ecoCode = best.eco.slice(0, 3);
      computed.openingName = best.name.slice(0, 80);
    }
  }

  // 9.
  if (input.sourcePgn && input.pgn && input.pgn.trim() !== "" && input.pgn !== input.sourcePgn) {
    let stored: ReplayedScore | null = null;
    try {
      stored = replayPgn(input.pgn);
    } catch {
      issues.push("Stored PGN does not replay");
    }
    if (stored) {
      if (stored.setup !== replayed.setup || epdOf(stored.startFen) !== epdOf(replayed.startFen)) {
        issues.push("Stored PGN differs from the source at ply 1");
      } else {
        const n = replayed.setup ? 0 : computed.startPly;
        for (let i = 0; i < n; i++) {
          if (stored.moves[i]?.san !== replayed.moves[i]?.san) {
            issues.push(`Stored PGN differs from the source at ply ${i + 1}`);
            break;
          }
        }
      }
    }
  }

  return { ok: issues.length === 0, issues, computed };
}
