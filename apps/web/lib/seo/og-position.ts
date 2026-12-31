// The position social card's input (phase-08 plan S2 SEO row, §9.4 "OG image ≤ 80 KB", §11 "Content integrity"):
// `/og?type=position&fen=<FEN>&orient=w|b&title=…&subtitle=…&v=<catalogVersion>` (app/og/route.tsx draws it with
// components/learn/og/board-svg.ts). Pure and unit-tested: the FEN is validated strictly (eight ranks of eight squares,
// one king per side, a side to move), the text is length-capped like the generic card's, and anything unusable makes
// the route fall back to the generic card instead of drawing a broken board.
import { OG_WORDMARK } from "@/lib/og/theme";

export interface PositionCardInput {
  /** The validated FEN (placement + side to move; the other fields are kept when present and valid). */
  fen: string;
  orientation: "w" | "b";
  sideToMove: "w" | "b";
  title: string;
  subtitle: string;
  /** "White to move" / "Black to move". */
  toMove: string;
}

const FEN_MAX = 100;
const TITLE_MAX = 120;
const SUBTITLE_MAX = 160;
const RANK = /^[prnbqkPRNBQK1-8]{1,8}$/;

/**
 * True for a FEN whose piece placement is a legal board shape: 8 ranks of exactly 8 squares, only piece letters and
 * digits 1–8 (no two digits in a row), exactly one king of each colour, no pawn on the first or last rank, and a side
 * to move. Castling / en-passant / counters are optional but must be well-formed when present.
 */
export function isValidFen(fen: string): boolean {
  if (fen.length === 0 || fen.length > FEN_MAX) return false;
  const fields = fen.trim().split(/\s+/);
  if (fields.length < 2 || fields.length > 6) return false;
  const [placement, side, castling, ep, half, full] = fields as [string, string, string?, string?, string?, string?];
  const ranks = placement.split("/");
  if (ranks.length !== 8) return false;
  let whiteKings = 0;
  let blackKings = 0;
  for (let i = 0; i < 8; i++) {
    const rank = ranks[i]!;
    if (!RANK.test(rank) || /\d\d/.test(rank)) return false;
    let squares = 0;
    for (const ch of rank) {
      if (/\d/.test(ch)) squares += Number(ch);
      else {
        squares += 1;
        if (ch === "K") whiteKings++;
        if (ch === "k") blackKings++;
        if ((ch === "P" || ch === "p") && (i === 0 || i === 7)) return false;
      }
    }
    if (squares !== 8) return false;
  }
  if (whiteKings !== 1 || blackKings !== 1) return false;
  if (side !== "w" && side !== "b") return false;
  if (castling !== undefined && !/^(-|K?Q?k?q?)$/.test(castling)) return false;
  if (ep !== undefined && !/^(-|[a-h][36])$/.test(ep)) return false;
  if (half !== undefined && !/^\d{1,3}$/.test(half)) return false;
  if (full !== undefined && !/^[1-9]\d{0,3}$/.test(full)) return false;
  return true;
}

const clean = (s: string | null | undefined, max: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** The card's input from `/og` query values, or null when the FEN is missing or invalid (→ the generic card). */
export function positionCardInput(params: {
  fen?: string | null;
  orient?: string | null;
  title?: string | null;
  subtitle?: string | null;
}): PositionCardInput | null {
  const fen = (params.fen ?? "").trim();
  if (!isValidFen(fen)) return null;
  const sideToMove = fen.split(/\s+/)[1] === "b" ? "b" : "w";
  const orientation = params.orient === "b" ? "b" : params.orient === "w" ? "w" : sideToMove;
  return {
    fen,
    orientation,
    sideToMove,
    title: clean(params.title, TITLE_MAX) || OG_WORDMARK,
    subtitle: clean(params.subtitle, SUBTITLE_MAX),
    toMove: sideToMove === "w" ? "White to move" : "Black to move",
  };
}

/** The title's size on the card: long titles step down so they stay within three lines of the text column. */
export function positionTitleSize(title: string): number {
  return title.length > 60 ? 34 : title.length > 32 ? 40 : 48;
}
