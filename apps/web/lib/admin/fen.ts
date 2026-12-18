// FEN validation for the admin position editor and the admin position API (phase-12 plan §8.10, §4.11 `fen_invalid`).
//
//   validateFenStrict(fen, engine)  the first failing check, in the plan's order, with the exact copy the editor shows;
//                                   valid → the hint "{White|Black} to move · checked with chess.js"
//   loadFenEngine()                 chess.js, imported on demand (the client loads it on the positions page only)
//
// The six structural checks need no chess.js; the "side not to move is in check" check and chess.js's own validation
// (castling rights, en passant, counters) run on the engine the caller passes. The rule names are the analytics enum
// `ADMIN_FEN_RULES` (`admin_position_fen_invalid.rule`, never the FEN itself). Client-safe: no server imports.

export const FEN_RULES = [
  "fields",
  "ranks",
  "rank_squares",
  "side_to_move",
  "kings",
  "pawn_rank",
  "opponent_in_check",
  "chess_js",
] as const;
export type FenRule = (typeof FEN_RULES)[number];

export const FEN_MESSAGES = {
  fields: "Not a legal FEN: it needs 6 fields separated by spaces.",
  ranks: (n: number) => `Not a legal FEN: it has ${n} ranks. A board needs exactly 8.`,
  rankSquares: (rank: number, n: number) => `Not a legal FEN: rank ${rank} has ${n} squares. Each rank needs exactly 8.`,
  sideToMove: "Not a legal FEN: the side to move must be w or b.",
  kings: "Not a legal FEN: each side needs exactly one king.",
  pawnRank: "Not a legal FEN: pawns can't stand on the first or last rank.",
  opponentInCheck: "Not a legal position: the side not to move is in check.",
  chessJs: (error: string) => `Not a legal FEN: ${error}`,
} as const;

/** The longest FEN the API accepts (plan §11.3). */
export const FEN_MAX_LENGTH = 100;

/** The standard start position (ADM-3b's default for a new draft). */
export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export type FenSide = "w" | "b";

export type FenFailure = { ok: false; rule: FenRule; message: string };
export type FenResult = { ok: true; sideToMove: FenSide; hint: string; fen: string } | FenFailure;

/** The part of chess.js this module uses (the real module satisfies it). */
export type FenEngine = {
  Chess: new (fen?: string, options?: { skipValidation?: boolean }) => { inCheck(): boolean };
  validateFen: (fen: string) => { ok: boolean; error?: string };
};

export const loadFenEngine = (): Promise<FenEngine> => import("chess.js") as Promise<FenEngine>;

const fail = (rule: FenRule, message: string): FenFailure => ({ ok: false, rule, message });

/** Squares a rank string covers: digits count as empty squares, every other character as one square. */
function squaresOf(rank: string): number {
  let n = 0;
  for (const ch of rank) n += /[1-9]/.test(ch) ? Number(ch) : 1;
  return n;
}

/** The checks that need no engine (§8.10 rows 1-6), in order; null when all pass. */
export function fenStructureIssue(fen: string): FenFailure | null {
  const fields = fen.trim().split(/\s+/);
  if (fen.trim() === "" || fields.length !== 6) return fail("fields", FEN_MESSAGES.fields);
  const ranks = fields[0]!.split("/");
  if (ranks.length !== 8) return fail("ranks", FEN_MESSAGES.ranks(ranks.length));
  for (let i = 0; i < 8; i++) {
    const n = squaresOf(ranks[i]!);
    // The first rank string is rank 8 (the top of the board as it is drawn).
    if (n !== 8) return fail("rank_squares", FEN_MESSAGES.rankSquares(8 - i, n));
  }
  if (fields[1] !== "w" && fields[1] !== "b") return fail("side_to_move", FEN_MESSAGES.sideToMove);
  const placement = fields[0]!;
  const whiteKings = placement.split("K").length - 1;
  const blackKings = placement.split("k").length - 1;
  if (whiteKings !== 1 || blackKings !== 1) return fail("kings", FEN_MESSAGES.kings);
  if (/[pP]/.test(ranks[0]!) || /[pP]/.test(ranks[7]!)) return fail("pawn_rank", FEN_MESSAGES.pawnRank);
  return null;
}

/** "White to move · checked with chess.js" (the editor's hint under a valid FEN). */
export function fenHint(side: FenSide): string {
  return `${side === "w" ? "White" : "Black"} to move · checked with chess.js`;
}

/** Collapses runs of whitespace (the stored FEN is the normalised one). */
export function normaliseFen(fen: string): string {
  return fen.trim().split(/\s+/).join(" ");
}

/** §8.10: the first failing check with its exact message, or the side to move and the hint. */
export function validateFenStrict(input: string, engine: FenEngine): FenResult {
  const structure = fenStructureIssue(input);
  if (structure) return structure;
  const fen = normaliseFen(input);
  const fields = fen.split(" ");
  const side = fields[1] as FenSide;
  // The side NOT to move must not be in check: hand the move to it (no castling or en passant, which could fail on
  // their own) and ask whether the side now to move is in check.
  const flipped = [fields[0], side === "w" ? "b" : "w", "-", "-", "0", "1"].join(" ");
  try {
    if (new engine.Chess(flipped, { skipValidation: true }).inCheck()) return fail("opponent_in_check", FEN_MESSAGES.opponentInCheck);
  } catch {
    // An engine that cannot load the placement reports it below.
  }
  const checked = engine.validateFen(fen);
  if (!checked.ok) {
    const error = (checked.error ?? "it is not valid.").replace(/^Invalid FEN:\s*/i, "");
    return fail("chess_js", FEN_MESSAGES.chessJs(error));
  }
  return { ok: true, sideToMove: side, hint: fenHint(side), fen };
}

/** "white" | "black" as `chess_positions."sideToMove"` stores it. */
export function storedSideOf(side: FenSide): "white" | "black" {
  return side === "w" ? "white" : "black";
}
