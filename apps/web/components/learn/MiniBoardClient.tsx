/**
 * MiniBoardClient (P8 plan S9 components, §9.5): the catalogue thumbnail from the shared pure renderer
 * (`og/board-svg.ts`), with no chess.js and no hooks. It renders the same markup on the server (static catalogue
 * pages) and on the client (search results of `OpeningsSearch`, the `PositionsBrowser` list), so a result card looks
 * exactly like the static card it replaces. Warm article-board squares, like P2's MiniBoard; pieces from
 * public/chess-icons. Large static boards use P4's `components/board/StaticBoard.tsx` instead.
 */
import { boardModel, BOARD_COLORS_CSS, pieceHref, PIECE_INSET, type Side, type Sq } from "./og/board-svg";

export type MiniBoardClientProps = {
  /** A full FEN, or only its placement field (CAT-3 `OpeningCard.placement`). */
  fen: string;
  /** Default: the FEN's side to move (White for a placement-only string). */
  orientation?: Side;
  /** Pixel size; `"fill"` = the container's width (square). Default 56. */
  size?: number | "fill";
  lastMove?: readonly [Sq, Sq] | null;
  /** Accessible name; omit for a decorative board next to its own text. */
  label?: string;
  className?: string;
  "data-testid"?: string;
};

export function MiniBoardClient({
  fen,
  orientation,
  size = 56,
  lastMove,
  label,
  className,
  "data-testid": testId = "mini-board",
}: MiniBoardClientProps) {
  const { cells, pieces } = boardModel(fen, { orientation, lastMove });
  const fill = size === "fill";
  const piece = 1 - 2 * PIECE_INSET;
  return (
    <svg
      viewBox="0 0 8 8"
      width={fill ? undefined : size}
      height={fill ? undefined : size}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      className={className}
      style={fill ? { display: "block", width: "100%", height: "auto", aspectRatio: "1 / 1" } : { display: "block", flex: "none" }}
      shapeRendering="crispEdges"
      data-testid={testId}
    >
      {cells.map((c) => (
        <rect key={c.sq} x={c.col} y={c.row} width={1} height={1} style={{ fill: c.dark ? BOARD_COLORS_CSS.dark : BOARD_COLORS_CSS.light }} />
      ))}
      {cells
        .filter((c) => c.last)
        .map((c) => (
          <rect key={`l-${c.sq}`} x={c.col} y={c.row} width={1} height={1} style={{ fill: BOARD_COLORS_CSS.last }} />
        ))}
      {pieces.map((p) => (
        <image key={p.sq} href={pieceHref(p.piece)} x={p.col + PIECE_INSET} y={p.row + PIECE_INSET} width={piece} height={piece} />
      ))}
    </svg>
  );
}
