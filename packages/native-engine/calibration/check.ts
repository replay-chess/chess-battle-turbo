// Checks rc-uci against chess.js 1.4.0 and the web's strength.ts, on random games from the calibration openings and the
// start position, and the data files:
//   1. the legal moves (as a set) and "in check" equal chess.js on every position;
//   2. "safe" is `allowsMateInOne` of strength.ts, and match.ts's `chooseMove` picks what `chooseBotMove` picks;
//   3. every line of a search is a legal move, with 1 to 4 lines, from the start FEN plus the move list;
//   4. perft of packages/chess-fixtures/perft/positions.json;
//   5. ladder-native.json is for this engine version and has sound rows.
//
//   ../../apps/web/node_modules/.bin/tsx calibration/check.ts [--positions 2000]

import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadOpenings } from "../../../apps/web/scripts/calibrate-bots";
import { allowsMateInOne, chooseBotMove, LADDER, type LadderRow, mulberry32 } from "../../game-core/src/bot/strength";
import { INITIAL_FEN } from "../../game-core/src/constants";
import { applyUci, Chess, startPlyOf, toUci } from "../../game-core/src/rules/chess";
import { detectEnd } from "../../game-core/src/rules/end";
import { positionCommand } from "../../../apps/web/features/engine/uci";
import { NativeEngine, PACKAGE, REPO } from "./engines";
import { chooseMove, type NativeRow } from "./match";

const { values } = parseArgs({ options: { positions: { type: "string", default: "2000" }, seed: { type: "string", default: "1" } } });
const wanted = Number(values.positions);
const rng = mulberry32(Number(values.seed));
const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)]!;
const starts = [INITIAL_FEN, ...loadOpenings().map((o) => o.fen), "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1"];
const weakRows: LadderRow[] = LADDER.filter((r) => r.weaken);

const engine = await NativeEngine.start();
const problems: string[] = [];
let positions = 0, picks = 0, searched = 0, games = 0;
while (positions < wanted && problems.length < 10) {
  const startFen = pick(starts);
  const chess = new Chess(startFen);
  const moves: string[] = [];
  games++;
  engine.newGame();
  while (positions < wanted) {
    const at = `${startFen} moves ${moves.join(" ")}`;
    const legal = chess.moves({ verbose: true }).map((m) => toUci(m));
    const [, count, , check, ...native] = (await engine.ask(`${positionCommand(startFen, moves)}\nmoves`, /^moves /)).at(-1)!.split(" ");
    if (Number(count) !== legal.length || [...legal].sort().join() !== native.sort().join()) problems.push(`legal moves differ: ${at}`);
    if ((check === "1") !== chess.isCheck()) problems.push(`check differs: ${at}`);
    positions++;
    if (legal.length === 0) break;

    if (positions % 5 === 0) {
      const multiPv = 1 + Math.floor(rng() * 4);
      const r = await engine.search({ startFen, moves, options: [["MultiPV", String(multiPv)]], go: `go nodes ${200 + Math.floor(rng() * 3000)}`, multiPv, stopAfterMs: 0 });
      searched++;
      if (r.lines.length < 1 || r.lines.length > multiPv || r.lines.some((l) => !legal.includes(l.uci)) || new Set(r.lines.map((l) => l.uci)).size !== r.lines.length) problems.push(`bad lines ${JSON.stringify(r.lines)}: ${at}`);
      if (positions % 20 === 0) {
        const fen = chess.fen();
        const safe = await engine.safeMoves(startFen, moves);
        for (const m of legal) if (safe.has(m) === allowsMateInOne(fen, m)) problems.push(`mate in one after ${m}: ${at}`);
        for (const row of weakRows) {
          const ref = `check-${positions}-${row.elo}`;
          const ply = startPlyOf(startFen) + moves.length;
          const a = chooseBotMove({ ref, ply, fen, row, lines: r.lines, engineBest: r.best });
          const b = await chooseMove({ ref, ply, chess, row, lines: r.lines, engineBest: r.best, safeMoves: async () => safe });
          picks++;
          if (a !== b) problems.push(`choice ${b} instead of ${a}: ${at}`);
        }
      }
    }
    if (detectEnd(chess) || moves.length > 250) break;
    const m = pick(legal);
    applyUci(chess, m);
    moves.push(m);
  }
}

const perft = JSON.parse(readFileSync(path.join(REPO, "packages", "chess-fixtures", "perft", "positions.json"), "utf8")).positions as { name: string; fen: string; depths: Record<string, number> }[];
let counts = 0;
for (const { name, fen, depths } of perft)
  for (const [depth, want] of Object.entries(depths)) {
    const line = (await engine.ask(`${positionCommand(fen, [])}\nperft ${depth}`, /^perft /)).at(-1)!;
    counts++;
    if (Number(line.split(" ").at(-1)) !== want) problems.push(`${name}: ${line}, expected ${want}`);
  }

const ladder = JSON.parse(readFileSync(path.join(PACKAGE, "ladder", "ladder-native.json"), "utf8")) as { engine: string; rows: NativeRow[] };
if (ladder.engine !== engine.version) problems.push(`the ladder is for ${ladder.engine}, the engine is ${engine.version}`);
if (ladder.rows.map((r) => r.elo).join() !== LADDER.map((r) => r.elo).join()) problems.push("the ladder's rungs differ from the web's");
ladder.rows.forEach((r, i) => {
  const before = ladder.rows[i - 1];
  const w = r.weaken;
  if (r.nodes < 1 || r.multiPv < 1 || r.multiPv > 4 || (w && (w.altPct < 0 || w.randomPct < 0 || w.altPct + w.randomPct > 1 + 1e-9 || r.multiPv < 2))) problems.push(`rung ${r.elo} is out of range`);
  if (before && (r.nodes < before.nodes || (w?.randomPct ?? 0) > (before.weaken?.randomPct ?? 0))) problems.push(`rung ${r.elo} is not stronger than ${before.elo} by its knobs`);
});
engine.close();
for (const p of problems) console.error(p);
console.log(`${positions} positions of ${games} random games: legal moves and check equal chess.js; ${searched} searches with legal lines; ${picks} move choices equal chooseBotMove; ${counts} perft counts; ladder for ${ladder.engine}; ${problems.length} problems`);
process.exit(problems.length ? 1 : 0);
