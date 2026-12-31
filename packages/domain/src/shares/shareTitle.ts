// A shared position's title, subtitle and tags (phase-09 plan §8.10 "Title and subtitle", §4.7 aside):
//   practice position → "Kasparov vs Topalov, 1999" / "After 23…Qd6" + its themes (≤ 4)
//   the viewer's own game → "From {displayName}'s game" / "Move {n} · {White|Black} to move" (never the opponent's
//                           name, the game ref or the moves)
//   a raw FEN → null / "{White|Black} to move"
// Lengths follow the `shares` columns (title ≤ 80, subtitle ≤ 40, theme ≤ 24).

export const SHARE_TITLE_MAX = 80;
export const SHARE_SUBTITLE_MAX = 40;
export const SHARE_THEME_MAX = 24;
export const SHARE_THEMES_MAX = 4;

export type ShareHeading = { title: string | null; subtitle: string | null; themes: string[] };

const clip = (s: string, max: number): string => {
  const points = Array.from(s);
  return points.length <= max ? s : `${points.slice(0, max - 1).join("").trimEnd()}…`;
};

const sideWord = (side: "w" | "b"): string => (side === "w" ? "White" : "Black");

/** "Garry Kasparov" → "Kasparov"; "Morphy, Paul" → "Morphy"; "Allies" stays. */
export function surname(name: string): string {
  const trimmed = name.trim();
  if (trimmed.includes(",")) return trimmed.split(",")[0]!.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  return words[words.length - 1] ?? trimmed;
}

/** "Kasparov vs Topalov, 1999" (no year → no comma). */
export function catalogueTitle(p: { white: string; black: string; year: number | null }): string {
  const vs = `${surname(p.white)} vs ${surname(p.black)}`;
  return clip(p.year != null ? `${vs}, ${p.year}` : vs, SHARE_TITLE_MAX);
}

/**
 * "After 23…Qd6" from the moves before the position: `startPly` is the ply number of the position (2·(fullmove−1) +
 * (black to move ? 1 : 0)), so the last move played is ply `startPly − 1`. Null when no move led there.
 */
export function afterLabel(startPly: number, prefixSans: string): string | null {
  const last = prefixSans.trim().split(/\s+/).filter(Boolean).pop();
  if (!last || startPly < 1) return null;
  const ply = startPly - 1;
  const moveNo = Math.floor(ply / 2) + 1;
  return clip(`After ${moveNo}${ply % 2 === 1 ? "…" : "."}${last}`, SHARE_SUBTITLE_MAX);
}

/** Up to 4 lower-case theme keys, each ≤ 24 characters, no duplicates. */
export function shareThemes(themes: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of themes) {
    const t = raw.trim().toLowerCase().slice(0, SHARE_THEME_MAX);
    if (t && !out.includes(t)) out.push(t);
    if (out.length === SHARE_THEMES_MAX) break;
  }
  return out;
}

export function catalogueHeading(p: {
  white: string;
  black: string;
  year: number | null;
  startPly: number;
  prefixSans: string;
  sideToMove: "w" | "b";
  themes: readonly string[];
}): ShareHeading {
  return {
    title: catalogueTitle(p),
    subtitle: afterLabel(p.startPly, p.prefixSans) ?? `${sideWord(p.sideToMove)} to move`,
    themes: shareThemes(p.themes),
  };
}

/** The fullmove number of a FEN (its 6th field; 1 when missing or malformed). */
export function fullmoveOf(fen: string): number {
  const n = Number.parseInt(fen.trim().split(/\s+/)[5] ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** "From Martin's game" / "Move 23 · White to move". The display name is the sharer's own. */
export function gameHeading(displayName: string, fen: string, sideToMove: "w" | "b"): ShareHeading {
  const name = clip(displayName.trim() || "a player", 60);
  return {
    title: clip(`From ${name}'s game`, SHARE_TITLE_MAX),
    subtitle: clip(`Move ${fullmoveOf(fen)} · ${sideWord(sideToMove)} to move`, SHARE_SUBTITLE_MAX),
    themes: [],
  };
}

/** The title of a share hidden from its owner's name (an ownerless share, or `showUsername` false; plan §11.3). */
export const ANONYMOUS_GAME_TITLE = "From a Replay Chess player's game";

/**
 * The title a reader sees. A share from the owner's game names the owner by their CURRENT name, and only while the
 * owner shows it; otherwise "From a Replay Chess player's game". Other titles (catalogue, FEN) are stored as made.
 * regression: share-title-keeps-name (verify-1 security F4: an ownerless share still read "From TestPlayerA E2E's game").
 */
export function shareTitleFor(row: { title: string | null; fromGame: boolean }, sharerName: string | null): string | null {
  if (!row.fromGame) return row.title;
  const name = sharerName?.trim() ?? "";
  return name ? gameHeading(name, "", "w").title : ANONYMOUS_GAME_TITLE;
}

export function fenHeading(sideToMove: "w" | "b"): ShareHeading {
  return { title: null, subtitle: `${sideWord(sideToMove)} to move`, themes: [] };
}
