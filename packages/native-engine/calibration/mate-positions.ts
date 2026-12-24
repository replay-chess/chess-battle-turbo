// Writes test/mates.h: positions with a known mate in 1, 2 and 3, from the CC0 Lichess puzzles of
// packages/chess-fixtures (the position after the setup move; the solver mates in N).
//   ../../apps/web/node_modules/.bin/tsx calibration/mate-positions.ts

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { applyUci, Chess } from "../../game-core/src/rules/chess";
import { PACKAGE, REPO } from "./engines";

const rows: string[] = [];
for (const n of [1, 2, 3]) {
  const puzzles = JSON.parse(readFileSync(path.join(REPO, "packages", "chess-fixtures", "puzzles", `mateIn${n}.json`), "utf8")).with as [string, string, string][];
  for (const [id, fen, line] of puzzles) {
    const moves = line.split(" ");
    if (moves.length !== 2 * n) throw new Error(`${id}: ${moves.length} plies for a mate in ${n}`);
    const chess = new Chess(fen);
    for (const [i, m] of moves.entries()) {
      if (!applyUci(chess, m)) throw new Error(`${id}: illegal ${m}`);
      if (i === 0) rows.push(`    { ${n}, "${chess.fen()}" }, /* ${id} */`);
    }
    if (!chess.isCheckmate()) throw new Error(`${id}: no mate`);
  }
}
writeFileSync(
  path.join(PACKAGE, "test", "mates.h"),
  `/* Made by calibration/mate-positions.ts from packages/chess-fixtures/puzzles (Lichess, CC0). Do not edit. */\n\nstatic const struct { int moves; const char *fen; } MATES[] = {\n${rows.join("\n")}\n};\n`,
);
console.log(`${rows.length} mates`);
