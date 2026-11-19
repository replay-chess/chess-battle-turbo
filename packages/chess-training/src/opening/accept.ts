// Judging a drill move (phase-08 plan §8.8 "Acceptance", S11; rct-b L7). Browser-safe (`/opening/accept`): chess.js,
// no ts-fsrs, no zod. The drill judges every move locally, with no network.
//
// A user move is correct when its UCI equals the expected UCI, or when the position it reaches has the same EPD (FEN
// fields 1–4: placement, side to move, castling, en passant; the move counters are ignored) as the position the line
// expects after that ply — a transposition: from the board's position after 1.Nf3 Nc6 2.e4, the user's 2…e5 reaches
// the EPD the line 1.e4 e5 2.Nf3 Nc6 expects. Any other legal move is wrong (shown 600 ms, then taken back); an
// illegal one never reaches the judge (the board refuses it) and is reported as such.
import { Chess } from "chess.js";

/** FEN fields 1–4. */
export function epdOf(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(" ");
}

/** Same placement, side to move, castling rights and en-passant square. */
export function sameEpd(a: string, b: string): boolean {
  return epdOf(a) === epdOf(b);
}

/** The EPD after playing `moves` (SAN or UCI, mixed allowed) from `startFen`. Throws on an illegal move. */
export function epdAfter(moves: readonly string[], startFen?: string): string {
  const chess = new Chess(startFen);
  for (const m of moves) {
    const uci = /^[a-h][1-8][a-h][1-8][qrbnQRBN]?$/.test(m) ? m.toLowerCase() : null;
    chess.move(uci ? { from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci.length === 5 ? { promotion: uci[4] } : {}) } : m);
  }
  return epdOf(chess.fen());
}

/** True when two move sequences from the same start reach the same EPD (a transposition). */
export function transposes(a: readonly string[], b: readonly string[], startFen?: string): boolean {
  return epdAfter(a, startFen) === epdAfter(b, startFen);
}

export type DrillVerdict = "exact" | "transposition" | "wrong" | "illegal";

export interface DrillJudgement {
  verdict: DrillVerdict;
  /** The user's move, when legal. */
  san: string | null;
  from: string | null;
  to: string | null;
  /** The position after the user's move, when legal. */
  fen: string | null;
}

/** "exact" and "transposition" are accepted. */
export function isAccepted(v: DrillVerdict): boolean {
  return v === "exact" || v === "transposition";
}

/**
 * Judges the user's `uci` from the board's position `fenBefore` against the line's expected ply (`expected.uci` and
 * `expected.fen`, the position after it).
 */
export function judgeDrillMove(fenBefore: string, uci: string, expected: { uci: string; fen: string }): DrillJudgement {
  const u = uci.toLowerCase();
  const none: DrillJudgement = { verdict: "illegal", san: null, from: null, to: null, fen: null };
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u)) return none;
  const chess = new Chess(fenBefore);
  let m;
  try {
    m = chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), ...(u.length === 5 ? { promotion: u[4] } : {}) });
  } catch {
    return none;
  }
  const played = { san: m.san, from: m.from, to: m.to, fen: chess.fen() };
  if (`${m.from}${m.to}${m.promotion ?? ""}` === expected.uci.toLowerCase()) return { verdict: "exact", ...played };
  if (sameEpd(played.fen, expected.fen)) return { verdict: "transposition", ...played };
  return { verdict: "wrong", ...played };
}

/** "Nf3 is a fine move, but it isn't the Italian. {idea}" (the S11 `wrong` status). */
export function wrongMoveStatus(san: string, openingShortName: string, idea: string | null): string {
  return `${san} is a fine move, but it isn't the ${openingShortName}.${idea ? ` ${idea}` : ""}`;
}
