// Chess-correctness fixtures for the tournament rules (phase-12 plan §12.5). Test-only (reads files): the pure
// modules never import this. Reused by the finish-statement equivalence test (`DB/test/live/tournament-score.int`).
// - DESIGN_POSITIONS: the five board FENs, read from `@repo/chess-fixtures/learn/positions.json` by slug, each with
//   the side to move the boards claim; BROKEN_FEN is the admin positions board's invalid variant (rank 2 has 9 squares).
// - Scoring endings (`endings/*.pgn`): games replayed through game-core, then scored. Tags: RcEnd (the end method),
//   RcPlies (plies from the game's start position), RcFlag (the side that flagged), RcAbandoned (the side that left),
//   RcWhiteStreak / RcWhiteFire (White's state before the game; Black starts fresh unless RcBlack* say otherwise),
//   RcWhitePoints / RcBlackPoints (the expected awards with the default rules).
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

export interface DesignPosition {
  slug: string;
  label: string;
  fen: string;
  sideToMove: "w" | "b";
}

const DESIGN: readonly { slug: string; label: string; sideToMove: "w" | "b" }[] = [
  { slug: "opera-game", label: "Morphy vs Duke Karl / Count Isouard, Paris 1858", sideToMove: "w" },
  { slug: "byrne-fischer-1956", label: "Byrne vs Fischer, New York 1956", sideToMove: "b" },
  { slug: "anderssen-kieseritzky-1851", label: "Anderssen vs Kieseritzky, London 1851", sideToMove: "w" },
  { slug: "topalov-shirov-1998", label: "Topalov vs Shirov, Linares 1998", sideToMove: "b" },
  { slug: "kasparov-topalov-1999", label: "Kasparov vs Topalov, Wijk aan Zee 1999", sideToMove: "w" },
];

export function designPositions(): DesignPosition[] {
  const file = require.resolve("@repo/chess-fixtures/learn/positions.json");
  const all = (JSON.parse(readFileSync(file, "utf8")) as { positions: { slug: string; fen: string }[] }).positions;
  return DESIGN.map((d) => {
    const p = all.find((x) => x.slug === d.slug);
    if (!p) throw new Error(`chess-fixtures has no ${d.slug}`);
    return { ...d, fen: p.fen };
  });
}

/** Kasparov–Topalov with `/1PP4P/` → `/1PP4PP/`, as `V4AdminPositions` builds its `fen_invalid` state. */
export const BROKEN_FEN = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4PP/1K1RR3 w - - 1 24";

export interface ScoringEnding {
  file: string;
  pgn: string;
  tags: Record<string, string>;
}

export function scoringEndings(): ScoringEnding[] {
  const dir = path.join(HERE, "endings");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".pgn"))
    .sort()
    .map((file) => {
      const pgn = readFileSync(path.join(dir, file), "utf8");
      const tags: Record<string, string> = {};
      for (const m of pgn.matchAll(/^\[(\w+) "([^"]*)"\]$/gm)) tags[m[1]!] = m[2]!;
      return { file, pgn, tags };
    });
}
