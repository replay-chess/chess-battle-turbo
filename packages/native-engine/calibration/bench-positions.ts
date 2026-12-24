// Writes engine/bench_positions.h: the 100 positions of rc_engine_bench, from the repository's own fixtures
// (perft, calibration openings, CC0 Lichess puzzles). Changing them changes RC_BENCH_SIGNATURE.
//   ../../apps/web/node_modules/.bin/tsx calibration/bench-positions.ts

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyUci, Chess } from "../../game-core/src/rules/chess";
import { loadOpenings } from "../../../apps/web/scripts/calibrate-bots";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = path.resolve(ROOT, "..", "chess-fixtures");
const json = (...p: string[]) => JSON.parse(readFileSync(path.join(FIXTURES, ...p), "utf8"));

const THEMES = ["advancedPawn", "bishopEndgame", "castling", "enPassant", "exposedKing", "knightEndgame", "mateIn2", "mateIn3", "pawnEndgame", "promotion", "queenEndgame", "queenRookEndgame", "rookEndgame", "sacrifice", "trappedPiece"];

const fens = new Set<string>();
for (const p of json("perft", "positions.json").positions) fens.add(p.fen);
for (const o of loadOpenings()) fens.add(o.fen);
for (const theme of THEMES) {
  const before = fens.size;
  for (const [, fen, moves] of json("puzzles", `${theme}.json`).with as [string, string, string][]) {
    const chess = new Chess(fen);
    if (!applyUci(chess, moves.split(" ")[0]!)) throw new Error(`${theme}: ${fen}`);
    fens.add(chess.fen());
    if (fens.size === before + 3) break;
  }
}
if (fens.size !== 100) throw new Error(`${fens.size} positions, not 100`);

const lines = [...fens].map((f) => `    "${f}",`);
writeFileSync(
  path.join(ROOT, "engine", "bench_positions.h"),
  `/* Made by calibration/bench-positions.ts from packages/chess-fixtures. Do not edit. */\n\nstatic const char *const BENCH_FENS[] = {\n${lines.join("\n")}\n};\n`,
);
console.log(`${fens.size} positions`);
