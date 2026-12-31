/**
 * The pure 8×8 board renderer for P8's public pages (plan §13.2 WP-2, §9.5): no React, no DOM, no chess.js. One
 * geometry for every static board the Learn pages draw without the interactive `Board`:
 *
 * - `MiniBoardClient` (components/learn/MiniBoardClient.tsx) renders `boardModel()` as JSX: the catalogue thumbnails,
 *   server-rendered on static pages and client-rendered in search results (same markup both ways);
 * - the OG route (`/og?type=position`, WP-5) draws `boardModel()` with satori, or embeds `boardSvgMarkup()`;
 * - large static boards reuse P4's `components/board/StaticBoard.tsx` (same `geometry.ts`), not a fork of it.
 *
 * Coordinates are board units: square (col, row) is the unit square at x = col, y = row with row 0 at the top, for
 * the given orientation. Squares and FEN parsing come from P2's pure `components/board/geometry.ts`.
 */
import { displayPos, isDarkSquare, parsePlacement, placementKey, SQUARES, sideToMove } from "@/components/board/geometry";
import type { PieceCode, Side, Sq } from "@/components/board/types";

export type { PieceCode, Side, Sq };

export interface BoardColors {
  light: string;
  dark: string;
  last: string;
}

/** The warm article board (P2 MiniBoard), themed through CSS variables: for markup inside the page. */
export const BOARD_COLORS_CSS: BoardColors = {
  light: "var(--article-board-light)",
  dark: "var(--article-board-dark)",
  last: "var(--article-board-last)",
};

/** The same squares as literal colours, for images (OG) where there are no CSS variables (lib/og/theme.ts PAPER). */
export const BOARD_COLORS_PAPER: BoardColors = {
  light: "#e9e2d4",
  dark: "#8f7865",
  last: "rgba(225,184,74,0.55)",
};

export interface BoardCell {
  sq: Sq;
  col: number;
  row: number;
  dark: boolean;
  last: boolean;
}

export interface BoardPiece {
  sq: Sq;
  col: number;
  row: number;
  piece: PieceCode;
}

export interface BoardModel {
  orientation: Side;
  cells: BoardCell[];
  pieces: BoardPiece[];
}

export interface BoardOptions {
  /** Default: the side to move (a FEN without that field → White). */
  orientation?: Side;
  lastMove?: readonly [Sq, Sq] | null;
}

/**
 * A full FEN or only its placement field ("r1bqkbnr/pppp1ppp/2n5/…", CAT-3's `OpeningCard.placement`): both work.
 * Malformed input yields the squares it could read (geometry.parsePlacement).
 */
export function boardModel(fen: string, options: BoardOptions = {}): BoardModel {
  const orientation = options.orientation ?? sideToMove(fen);
  const last = new Set<Sq>(options.lastMove ?? []);
  const cells = SQUARES.map((sq) => {
    const { col, row } = displayPos(sq, orientation);
    return { sq, col, row, dark: isDarkSquare(sq), last: last.has(sq) };
  });
  const pieces = [...parsePlacement(fen)].map(([sq, piece]) => {
    const { col, row } = displayPos(sq, orientation);
    return { sq, col, row, piece };
  });
  return { orientation, cells, pieces };
}

/** FEN field 1 (piece placement); the whole string when it has no spaces. */
export function placementOf(fen: string): string {
  return placementKey(fen);
}

/** Public URL of a piece image (public/chess-icons), absolute when `origin` is given (OG renderers need it). */
export function pieceHref(piece: PieceCode, origin = ""): string {
  return `${origin.replace(/\/+$/, "")}/chess-icons/${piece}.png`;
}

/** Inset of a piece inside its square, in board units (the P2 MiniBoard's 0.05). */
export const PIECE_INSET = 0.05;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

export interface BoardSvgOptions extends BoardOptions {
  colors?: BoardColors;
  /** Piece image URL; default `pieceHref(piece)`. An OG renderer passes absolute or data: URLs. */
  pieceHref?: (piece: PieceCode) => string;
  /** Accessible name; omitted → `aria-hidden="true"`. */
  label?: string;
  /** width/height attributes in px; omitted → the SVG scales with its box (viewBox 0 0 8 8). */
  size?: number;
}

/** A standalone `<svg>` string of the board (same geometry and colours as `MiniBoardClient`). */
export function boardSvgMarkup(fen: string, options: BoardSvgOptions = {}): string {
  const { cells, pieces } = boardModel(fen, options);
  const colors = options.colors ?? BOARD_COLORS_PAPER;
  const href = options.pieceHref ?? ((p: PieceCode) => pieceHref(p));
  const size = options.size ? ` width="${options.size}" height="${options.size}"` : "";
  const a11y = options.label ? ` role="img" aria-label="${escapeXml(options.label)}"` : ` aria-hidden="true"`;
  const squares = cells
    .map((c) => `<rect x="${c.col}" y="${c.row}" width="1" height="1" fill="${c.dark ? colors.dark : colors.light}"/>`)
    .join("");
  const lastRects = cells
    .filter((c) => c.last)
    .map((c) => `<rect x="${c.col}" y="${c.row}" width="1" height="1" fill="${colors.last}"/>`)
    .join("");
  const size1 = 1 - 2 * PIECE_INSET;
  const images = pieces
    .map(
      (p) =>
        `<image href="${escapeXml(href(p.piece))}" x="${p.col + PIECE_INSET}" y="${p.row + PIECE_INSET}" width="${size1}" height="${size1}"/>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"${size}${a11y} shape-rendering="crispEdges">${squares}${lastRects}${images}</svg>`;
}
