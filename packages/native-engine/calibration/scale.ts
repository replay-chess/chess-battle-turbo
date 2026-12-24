// Compares the centipawns of both engines, for the factor in engine/rc_engine.c (CP_NUM / CP_DEN).
//
//   ../../apps/web/node_modules/.bin/tsx calibration/scale.ts [--per-theme 25] [--workers 2] [--out <file.json>]
//
// Positions: packages/chess-fixtures/grades/positions.jsonl, the 50 calibration openings, and positions from human
// games (the start positions of the CC0 puzzle fixtures). Only positions that Stockfish puts within ±600 count; the
// factor is fitted through zero, because both engines call an equal position 0.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadOpenings } from "../../../apps/web/scripts/calibrate-bots";
import { NativeEngine, REPO, WasmEngine, webEngine } from "./engines";

const { values } = parseArgs({ options: { "per-theme": { type: "string", default: "25" }, workers: { type: "string", default: "2" }, out: { type: "string" } } });
const FIXTURES = path.join(REPO, "packages", "chess-fixtures");
const THEMES = ["advancedPawn", "bishopEndgame", "exposedKing", "fork", "hangingPiece", "kingsideAttack", "knightEndgame", "long", "pawnEndgame", "pin", "queenEndgame", "queensideAttack", "rookEndgame", "sacrifice", "short", "skewer", "trappedPiece", "veryLong"];

const sets: Record<string, Set<string>> = { grades: new Set(), openings: new Set(loadOpenings().map((o) => o.fen)), games: new Set() };
for (const line of readFileSync(path.join(FIXTURES, "grades", "positions.jsonl"), "utf8").trim().split("\n")) sets.grades!.add(JSON.parse(line).fen);
for (const theme of THEMES)
  for (const row of JSON.parse(readFileSync(path.join(FIXTURES, "puzzles", `${theme}.json`), "utf8")).with.slice(0, Number(values["per-theme"]))) sets.games!.add(row[1]);

const NATIVE_GO = "go nodes 60000";
const WEB_GO = "go nodes 200000";

interface Point { set: string; fen: string; native: number; web: number }
const points: Point[] = [];
const jobs = Object.entries(sets).flatMap(([set, fens]) => [...fens].map((fen) => ({ set, fen })));
let next = 0;

async function worker() {
  const native = await NativeEngine.start();
  const web = await WasmEngine.start(webEngine().glue);
  for (let i = next++; i < jobs.length; i = next++) {
    const { set, fen } = jobs[i]!;
    const job = { startFen: fen, moves: [], multiPv: 1, stopAfterMs: 60_000 };
    native.newGame();
    web.newGame();
    const n = (await native.search({ ...job, options: [["MultiPV", "1"]], go: NATIVE_GO })).lines[0];
    const w = (await web.search({ ...job, options: [["UCI_LimitStrength", "false"], ["Skill Level", "20"], ["MultiPV", "1"]], go: WEB_GO })).lines[0];
    if (n?.cp !== undefined && w?.cp !== undefined) points.push({ set, fen, native: n.cp, web: w.cp });
  }
  native.close();
  web.close();
}
await Promise.all(Array.from({ length: Number(values.workers) }, worker));

const near = (max: number, set?: string) => points.filter((p) => Math.abs(p.web) <= max && (!set || p.set === set));
/** web = k × native: total least squares through zero is symmetric in the two engines' noise. */
function slope(list: Point[]): number {
  const xx = list.reduce((s, p) => s + p.native ** 2, 0);
  const yy = list.reduce((s, p) => s + p.web ** 2, 0);
  const xy = list.reduce((s, p) => s + p.native * p.web, 0);
  return Math.sqrt(yy / xx) * Math.sign(xy);
}
const correlation = (list: Point[]) => list.reduce((s, p) => s + p.native * p.web, 0) / Math.sqrt(list.reduce((s, p) => s + p.native ** 2, 0) * list.reduce((s, p) => s + p.web ** 2, 0));
const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;

const rows = [...Object.keys(sets), undefined].flatMap((set) =>
  [100, 300, 600].map((max) => {
    const list = near(max, set);
    return { set: set ?? "all", within: max, positions: list.length, factor: Number(slope(list).toFixed(3)), correlation: Number(correlation(list).toFixed(3)), medianError: median(list.map((p) => Math.abs(p.web - p.native))) };
  }),
);
console.table(rows);
if (values.out) writeFileSync(values.out, `${JSON.stringify({ nativeGo: NATIVE_GO, webGo: WEB_GO, rows, points }, null, 1)}\n`);
process.exit(0);
