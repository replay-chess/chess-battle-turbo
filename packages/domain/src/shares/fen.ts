// A position someone may share (phase-09 plan §8.10 "FEN validation"): chess.js accepts the FEN, there is exactly one
// king of each colour, no pawn stands on the first or last rank, the side NOT to move is not in check, and there are at
// most 32 pieces. Anything else is 422 `illegal_position`. The stored FEN is chess.js's normalised form (a FEN without
// its two clock fields gets "0 1").
import { Chess, validateFen } from "chess.js";

export type FenCheck = { ok: true; fen: string; sideToMove: "w" | "b" } | { ok: false; reason: string };

function countIn(placement: string, piece: string): number {
  let n = 0;
  for (const ch of placement) if (ch === piece) n++;
  return n;
}

export function checkShareFen(input: string): FenCheck {
  const trimmed = typeof input === "string" ? input.trim().replace(/\s+/g, " ") : "";
  if (trimmed === "" || trimmed.length > 100) return { ok: false, reason: "fen_rejected" };
  // The contracts' FenLoose lets the two clock fields be left out: a position without them starts its clocks fresh.
  const fen = trimmed.split(" ").length === 4 ? `${trimmed} 0 1` : trimmed;
  const valid = validateFen(fen);
  if (!valid.ok) return { ok: false, reason: "fen_rejected" };
  const [placement = "", side = "w"] = fen.split(" ");
  if (countIn(placement, "K") !== 1 || countIn(placement, "k") !== 1) return { ok: false, reason: "kings" };
  const pieces = placement.replace(/[^pnbrqkPNBRQK]/g, "").length;
  if (pieces > 32) return { ok: false, reason: "too_many_pieces" };
  const ranks = placement.split("/");
  if (/[pP]/.test(ranks[0] ?? "") || /[pP]/.test(ranks[7] ?? "")) return { ok: false, reason: "pawn_on_back_rank" };
  let normalised: string;
  try {
    normalised = new Chess(fen).fen();
  } catch {
    return { ok: false, reason: "fen_rejected" };
  }
  // The side not to move must not be in check: hand the move to it (no en passant square) and ask chess.js.
  const parts = normalised.split(" ");
  const flipped = [parts[0], side === "w" ? "b" : "w", parts[2], "-", parts[4] ?? "0", parts[5] ?? "1"].join(" ");
  try {
    if (new Chess(flipped).inCheck()) return { ok: false, reason: "opponent_in_check" };
  } catch {
    return { ok: false, reason: "fen_rejected" };
  }
  return { ok: true, fen: normalised, sideToMove: side === "b" ? "b" : "w" };
}
