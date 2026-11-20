/**
 * StaticBoard (phase-04 plan §4.0; extended by phase-11 plan §4.0 `StaticBoard`): a FEN as inline SVG for asides,
 * cards, the marketing pages and blog thumbnails. No hooks, no client JavaScript of its own and no chess.js (a small
 * placement parser): 64 squares, pieces as <image> from public/chess-icons, optional marks, `role="img"` +
 * `aria-label`. No ids inside (no gradients, no <marker>): a page may render the same board in two or three places,
 * only one of them displayed.
 *
 * It fills its container's width (square, `aspect-ratio: 1`); size it from CSS, so it never shifts the layout.
 * Orientation follows `orientation` (default: the side to move, as the onboarding boards show it).
 *
 * Variants (P11): `live` (default; ChessBoard's neutral colours `--board-light-center` / `--board-dark-center`),
 * `article` (the blog/marketing board, `--article-board-light` #e9e2d4 / `--article-board-dark` #8f7865) and `thumb`
 * (the article colours at 56 px, for the blog index). Marks: the last move (squares), arrows (polygons) and one badge
 * (the owner's icons in public/board_icons/svg, B8). An invalid FEN renders a text fallback with the same accessible
 * name and is logged (Sentry through the lazy logger), never a broken board.
 */
import { logger } from "@/lib/logger";
import { BADGE_ICON } from "./badge-icons";
import { displayPos, isDarkSquare, parsePlacement, pieceColor, SQUARES, sideToMove } from "./geometry";
import type { BadgeKind, PieceCode, Side, Sq } from "./types";

/** Not PieceLayer's `pieceSrc`: that module is a client component, and a server component may not call into it. */
const pieceHref = (p: PieceCode) => `/chess-icons/${p}.png`;

export type StaticBoardVariant = "live" | "article" | "thumb";

export type StaticBoardArrow = { from: Sq; to: Sq; /** Any CSS colour (default: the article "selected" blue). */ color?: string };

export type StaticBoardMarks = {
  last?: readonly [Sq, Sq] | null;
  arrows?: readonly StaticBoardArrow[];
};

export type StaticBoardProps = {
  fen: string;
  /** Accessible name ("Kasparov vs Topalov 1999, after 23…Qd6. White to move."). */
  label: string;
  orientation?: Side;
  /** The last move's squares (P4 prop; same as `marks.last`). */
  lastMove?: readonly [Sq, Sq] | null;
  variant?: StaticBoardVariant;
  marks?: StaticBoardMarks;
  /** One badge on a square (move quality, mate, …). */
  badge?: { square: Sq; kind: BadgeKind } | null;
  className?: string;
  "data-testid"?: string;
};

const COLORS: Record<StaticBoardVariant, { light: string; dark: string }> = {
  live: { light: "var(--board-light-center)", dark: "var(--board-dark-center)" },
  article: { light: "var(--article-board-light)", dark: "var(--article-board-dark)" },
  thumb: { light: "var(--article-board-light)", dark: "var(--article-board-dark)" },
};

const ARROW_DEFAULT = "rgba(76, 118, 151, 0.85)";

/** End-of-game icons that come in a white and a black version (the king's colour on the square), as BadgeLayer. */
const BY_COLOR: Partial<Record<BadgeKind, string>> = { mate: "checkmate", flag: "resign", draw: "draw" };

/** The owner's icon for a badge (public/board_icons/svg), or null when the kind has none. */
export function staticBadgeHref(kind: BadgeKind, sq: Sq, fen: string): string | null {
  const plain = BADGE_ICON[kind];
  if (plain) return `/board_icons/svg/${plain}.svg`;
  const pair = BY_COLOR[kind];
  if (!pair) return null;
  const p = parsePlacement(fen).get(sq);
  return `/board_icons/svg/${pair}_${p && pieceColor(p) === "b" ? "black" : "white"}.svg`;
}

/**
 * True when the FEN's placement field is a legal 8×8 layout: eight ranks of piece letters and digits 1–8 that each sum
 * to eight files (two digits in a row are refused). Whether the position is legal chess is chess.js's job, in tests.
 */
export function isValidPlacement(fen: string): boolean {
  const placement = String(fen ?? "").trim().split(/\s+/)[0] ?? "";
  const ranks = placement.split("/");
  if (ranks.length !== 8) return false;
  for (const rank of ranks) {
    let files = 0;
    let prevDigit = false;
    for (const ch of rank) {
      if (ch >= "1" && ch <= "8") {
        if (prevDigit) return false;
        files += Number(ch);
        prevDigit = true;
      } else if ("pnbrqkPNBRQK".includes(ch)) {
        files += 1;
        prevDigit = false;
      } else {
        return false;
      }
    }
    if (files !== 8) return false;
  }
  return true;
}

/** The arrow as one polygon in board units (shaft + head), from square centre to square centre; "" for a null move. */
export function arrowPolygon(from: Sq, to: Sq, side: Side): string {
  const a = displayPos(from, side);
  const b = displayPos(to, side);
  const [x1, y1, x2, y2] = [a.col + 0.5, a.row + 0.5, b.col + 0.5, b.row + 0.5];
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len === 0) return "";
  const [ux, uy] = [(x2 - x1) / len, (y2 - y1) / len];
  const [nx, ny] = [-uy, ux];
  const shaft = 0.075;
  const headLen = 0.42;
  const headHalf = 0.21;
  const end = len - 0.08;
  const neck = Math.max(end - headLen, 0.15);
  const at = (d: number, off: number) => `${(x1 + ux * d + nx * off).toFixed(3)},${(y1 + uy * d + ny * off).toFixed(3)}`;
  return [at(0.15, shaft), at(neck, shaft), at(neck, headHalf), at(end, 0), at(neck, -headHalf), at(neck, -shaft), at(0.15, -shaft)].join(" ");
}

export function StaticBoard({
  fen,
  label,
  orientation,
  lastMove,
  variant = "live",
  marks,
  badge,
  className,
  "data-testid": testId = "static-board",
}: StaticBoardProps) {
  const size = variant === "thumb" ? { width: 56, height: 56, flex: "none" as const } : { width: "100%", height: "auto" };
  if (!isValidPlacement(fen)) {
    logger.warn("static-board: invalid FEN", { variant, length: String(fen ?? "").length });
    return (
      <div
        role="img"
        aria-label={label}
        className={className}
        data-testid={testId}
        data-invalid-fen=""
        style={{
          ...size,
          aspectRatio: "1 / 1",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "var(--cb-surface-elevated)",
          color: "var(--cb-text-soft)",
          fontSize: "0.75rem",
          textAlign: "center",
        }}
      >
        {variant === "thumb" ? null : "Board unavailable"}
      </div>
    );
  }
  const side = orientation ?? sideToMove(fen);
  const placement = parsePlacement(fen);
  const colors = COLORS[variant];
  const last = marks?.last ?? lastMove ?? null;
  const badgeHref = badge ? staticBadgeHref(badge.kind, badge.square, fen) : null;
  const badgeAt = badge ? displayPos(badge.square, side) : null;
  // 34 % of a square at its top-right corner, offset 9 % and kept inside the board (BadgeLayer's rule).
  const BADGE = 0.34;
  return (
    <svg
      viewBox="0 0 8 8"
      role="img"
      aria-label={label}
      focusable="false"
      className={className}
      data-testid={testId}
      data-fen={fen}
      data-variant={variant}
      preserveAspectRatio="xMidYMid meet"
      style={{ display: "block", ...size, aspectRatio: "1 / 1" }}
    >
      {SQUARES.map((sq) => {
        const { col, row } = displayPos(sq, side);
        return (
          <rect
            key={sq}
            x={col}
            y={row}
            width={1}
            height={1}
            shapeRendering="crispEdges"
            style={{ fill: isDarkSquare(sq) ? colors.dark : colors.light }}
          />
        );
      })}
      {last
        ? last.map((sq) => {
            const { col, row } = displayPos(sq, side);
            return <rect key={`last-${sq}`} x={col} y={row} width={1} height={1} style={{ fill: "var(--article-board-last)" }} />;
          })
        : null}
      {[...placement].map(([sq, p]) => {
        const { col, row } = displayPos(sq, side);
        return <image key={sq} href={pieceHref(p)} x={col + 0.04} y={row + 0.04} width={0.92} height={0.92} />;
      })}
      {(marks?.arrows ?? []).map((a, i) => {
        const points = arrowPolygon(a.from, a.to, side);
        return points ? (
          <polygon key={`arrow-${i}`} points={points} style={{ fill: a.color ?? ARROW_DEFAULT }} data-arrow={`${a.from}${a.to}`} />
        ) : null;
      })}
      {badge && badgeHref && badgeAt ? (
        <image
          href={badgeHref}
          x={Math.min(badgeAt.col + 1 - BADGE + 0.09, 8 - BADGE)}
          y={Math.max(badgeAt.row - 0.09, 0)}
          width={BADGE}
          height={BADGE}
          data-badge={badge.kind}
        />
      ) : null}
    </svg>
  );
}
