import { publicHost } from "@/lib/public-origin";
// Social-card theme (phase-03 plan §3.2 `app/og/route.tsx` row, §5.5): the colours, sizes and pure helpers the
// generic card (`/og`) and the share image (`/r/<code>/og`) both use. `next/og` (satori) renders inline styles only,
// so every value here is a literal, mirrored from the design system tokens (DS tokens.json; app/globals.css :root):
// paper #faf9f6, ink #1a1a1a, accent #3d3229, the warm article-board squares and the move-quality colours.
// No React and no Next imports: the card elements live in ./cards.tsx; this file is unit-tested in plain Node.

/** The 1.91:1 card every network unfurls (Open Graph, X `summary_large_image`). */
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

/** The generic card's palette (unchanged from the P0 `/og` design: black, white text, a faint grid). */
export const GENERIC = {
  bg: "#000000",
  text: "#ffffff",
  soft: "rgba(255,255,255,0.4)",
  label: "rgba(255,255,255,0.6)",
  labelBorder: "rgba(255,255,255,0.2)",
  faint: "rgba(255,255,255,0.3)",
  grid: "linear-gradient(90deg, white 1px, transparent 1px), linear-gradient(white 1px, transparent 1px)",
} as const;

/** The share card's palette (DS light theme). */
export const PAPER = {
  bg: "#faf9f6",
  surface: "#ffffff",
  ink: "#1a1a1a",
  soft: "rgba(0,0,0,0.62)",
  border: "rgba(0,0,0,0.12)",
  accent: "#3d3229",
  boardLight: "#e9e2d4",
  boardDark: "#8f7865",
  boardLast: "rgba(225,184,74,0.55)",
  /** The engine's move on a key moment (`mq-best`, the review's reveal arrow). */
  arrow: "#7d9d3e",
} as const;

/** The domain printed on every card. */
export const OG_DOMAIN = publicHost();
export const OG_WORDMARK = "ReplayChess";

/**
 * fix-r27 (audit item 3): the cards' four symbols as drawn shapes (24×24 view box, one filled path each). As text
 * (♚ ♞ ✦ ♟) they are not in the font `next/og` bundles (Noto Sans, Latin), so every render asked Google Fonts for a
 * fallback at run time: `fonts.googleapis.com` named two families, the `fonts.gstatic.com` file of the first (Noto
 * Sans Symbols, which has no chess pieces) answered 400 (540 failed calls in 30 days, some hanging for minutes), the
 * whole fallback was dropped and the symbol was drawn as an empty box. A card whose text is Latin now makes no
 * network call for fonts. Keyed by the symbol, so `GENERIC_LABELS` and the `/og` contract are unchanged.
 */
export const OG_GLYPH_PATHS: Readonly<Record<string, string>> = {
  // Pawn: head, collar, body, base.
  "♟": "M12 2.5a3.6 3.6 0 0 1 2.3 6.4h1.2v2h-1.6c.4 3 1.6 5 3.6 6.6h1v3H5.5v-3h1c2-1.6 3.2-3.6 3.6-6.6H8.5v-2h1.2A3.6 3.6 0 0 1 12 2.5z",
  // King: cross, body, base.
  "♚": "M11 1.5h2v2h2v2h-2v2.2c3.6.5 6 2.6 6 5.3 0 1.6-.9 3-2.2 4.5H18v3H6v-3h1.2C5.9 16 5 14.6 5 13c0-2.7 2.4-4.8 6-5.3V5.5H9v-2h2z",
  // Knight: head facing left, base.
  "♞": "M8 17.5c.2-3.2 1.4-5 3.4-6.6l-2.9 1.1-1.8-.5L5.5 9.6l4.3-4.4.7-2.7 2 2c4 .9 6.5 4.2 6.5 9v4h.5v3h-14v-3z",
  // Four-pointed star.
  "✦": "M12 1.5l2.7 7.8 7.8 2.7-7.8 2.7-2.7 7.8-2.7-7.8L1.5 12l7.8-2.7z",
};

/** The drawn path of a card symbol, or null (then the card prints nothing rather than ask for a font). */
export function ogGlyphPath(symbol: string): string | null {
  return OG_GLYPH_PATHS[symbol] ?? null;
}

/** The generic card's labels by `?type=` (the P0 `/og` route). */
export const GENERIC_LABELS: Record<string, { label: string; icon: string }> = {
  legend: { label: "Chess Legend", icon: "♚" },
  opening: { label: "Chess Opening", icon: "♞" },
  blog: { label: "Blog", icon: "✦" },
  profile: { label: "Player Profile", icon: "♟" },
};

/** What a revoked, expired or unknown share's image shows: the generic card, with no names and no board. */
export const SHARE_FALLBACK_CARD: GenericCardInput = {
  title: OG_WORDMARK,
  subtitle: "Every game graded move by move, then turned into a lesson.",
  label: "",
  icon: "♟",
};

export interface GenericCardInput {
  title: string;
  subtitle: string;
  /** Empty for no label chip. */
  label: string;
  icon: string;
}

/** The generic card's text from `/og` query values: length caps and the `type` label (unknown type → no chip). */
export function genericCardInput(params: { title?: string | null; subtitle?: string | null; type?: string | null }): GenericCardInput {
  const meta = params.type ? GENERIC_LABELS[params.type] : undefined;
  return {
    title: (params.title || OG_WORDMARK).slice(0, 200),
    subtitle: (params.subtitle || "").slice(0, 300),
    label: meta?.label ?? "",
    icon: meta?.icon ?? "♟",
  };
}

/** The title's size: long titles step down so they stay within two lines. */
export function genericTitleSize(title: string): number {
  return title.length > 40 ? 48 : 64;
}

// ── Board geometry for the share image (64 absolutely placed squares; satori has no CSS grid) ─────────────────────

export const FILES = "abcdefgh";

/** Top-left of a square in board units (0..7), White at the bottom unless `orientation` is "b". */
export function squareOrigin(sq: string, orientation: "w" | "b"): { col: number; row: number } {
  const file = FILES.indexOf(sq.charAt(0));
  const rank = Number(sq.charAt(1)) - 1;
  return orientation === "w" ? { col: file, row: 7 - rank } : { col: 7 - file, row: rank };
}

export function isDarkSquare(sq: string): boolean {
  const file = FILES.indexOf(sq.charAt(0));
  const rank = Number(sq.charAt(1)) - 1;
  return (file + rank) % 2 === 0;
}

/** Every square in FEN order (a8 … h1). */
export const ALL_SQUARES: readonly string[] = (() => {
  const out: string[] = [];
  for (let r = 8; r >= 1; r--) for (const f of FILES) out.push(`${f}${r}`);
  return out;
})();

/** The pieces of a FEN's placement field as square → "wk" | "bp" … (the /chess-icons file names). */
export function placementPieces(fen: string): Map<string, string> {
  const out = new Map<string, string>();
  const placement = fen.split(" ")[0] ?? "";
  const ranks = placement.split("/");
  if (ranks.length !== 8) return out;
  ranks.forEach((rank, i) => {
    let file = 0;
    for (const ch of rank) {
      if (/[1-8]/.test(ch)) {
        file += Number(ch);
        continue;
      }
      const lower = ch.toLowerCase();
      if (!"kqrbnp".includes(lower) || file > 7) return;
      const color = ch === lower ? "b" : "w";
      out.set(`${FILES.charAt(file)}${8 - i}`, `${color}${lower}`);
      file += 1;
    }
  });
  return out;
}

/** An absolute URL for an image under /public: satori fetches images itself, so it needs the origin. */
export function publicAsset(origin: string, path: string): string {
  return `${origin.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

/** Centre of a square in pixels on a board of `size` px. */
export function squareCentre(sq: string, orientation: "w" | "b", size: number): { x: number; y: number } {
  const { col, row } = squareOrigin(sq, orientation);
  const s = size / 8;
  return { x: col * s + s / 2, y: row * s + s / 2 };
}

/**
 * The arrow polygon from one square to another on a board of `size` px: a shaft of `size/64` half-width and a head
 * of `size/24`, stopping short of the target centre so the head points at the piece (the board's ArrowLayer shape).
 */
export function arrowPolygon(from: string, to: string, orientation: "w" | "b", size: number): string {
  const a = squareCentre(from, orientation, size);
  const b = squareCentre(to, orientation, size);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const shaft = size / 64;
  const head = size / 24;
  const tipX = b.x - ux * (size / 40);
  const tipY = b.y - uy * (size / 40);
  const baseX = tipX - ux * head * 1.4;
  const baseY = tipY - uy * head * 1.4;
  const nx = -uy;
  const ny = ux;
  const pts: [number, number][] = [
    [a.x + nx * shaft, a.y + ny * shaft],
    [baseX + nx * shaft, baseY + ny * shaft],
    [baseX + nx * head, baseY + ny * head],
    [tipX, tipY],
    [baseX - nx * head, baseY - ny * head],
    [baseX - nx * shaft, baseY - ny * shaft],
    [a.x - nx * shaft, a.y - ny * shaft],
  ];
  return pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
}
