// Grades source games with Stockfish and keeps the raw arrays in data/analysis.json (evals, second best, best move per
// position, pass-2 lines). The build turns them into reviews with the server's own grading library, so no engine is
// needed to build or test. Run it only for a new source game:
//   STOCKFISH_JS=…/stockfish-18-lite-single.js pnpm --filter @repo/native-fixtures analyse <game id> …
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { gradePlies, type AnalysisInput } from "@repo/chess-analysis/analysis";
import { encodeMove, fromEngineScore, NO_SECOND, type Color } from "@repo/chess-analysis/codec";
import { acceptMoves, pass2Candidates } from "@repo/chess-analysis/moments";
import { replayUci } from "@repo/chess-analysis/replay";
import { ENGINE_PROFILE } from "@repo/chess-analysis/version";
import { isBook } from "../src/openings";
import { poolGame } from "../src/pool";
import { Uci } from "./uci";

export type RawAnalysis = { evals: number[]; second: number[]; best: number[]; lines: Record<string, { pv: string[]; accept: string[] }> };

const OUT = new URL(process.env.ANALYSIS_OUT ?? "../data/analysis.json", import.meta.url);

async function analyse(engine: Uci, id: string): Promise<RawAnalysis> {
  const game = poolGame(id);
  const replay = replayUci(game.startFen, game.moves);
  const raw: RawAnalysis = { evals: [], second: [], best: [], lines: {} };
  await engine.set({ MultiPV: ENGINE_PROFILE.pass1.multipv });
  for (let i = 0; i <= game.moves.length; i++) {
    const fen = replay.fens[i] as string;
    const mover = fen.split(" ")[1] as Color;
    const { best, lines } = await engine.go(game.startFen, game.moves.slice(0, i), `nodes ${ENGINE_PROFILE.pass1.nodes}`);
    if (!best) {
      // Mate (the side to move is mated) or stalemate.
      const mated = replay.san[i - 1]?.endsWith("#") ?? false;
      raw.evals.push(mated ? (mover === "w" ? -30_000 : 30_000) : 0);
      raw.second.push(NO_SECOND);
      raw.best.push(0);
      continue;
    }
    const first = lines[0];
    if (!first) throw new Error(`${id}: no line at ply ${i}`);
    raw.evals.push(fromEngineScore(first.score, mover));
    raw.second.push(lines[1] ? fromEngineScore(lines[1].score, mover) : NO_SECOND);
    raw.best.push(encodeMove(first.pv[0] ?? best));
  }
  const input: AnalysisInput = { startFen: game.startFen, startPly: game.startPly, moves: game.moves, ...raw, lines: {}, isBook, members: [{ side: game.side, result: null }] };
  const { grades } = gradePlies(input);
  const plies = pass2Candidates({ grades, members: [game.side], startMover: replay.startMover, fens: replay.fens, uci: replay.uci });
  await engine.set({ MultiPV: ENGINE_PROFILE.pass2.multipv });
  for (const ply of plies) {
    const mover = (replay.fens[ply] as string).split(" ")[1] as Color;
    const { lines } = await engine.go(game.startFen, game.moves.slice(0, ply), `nodes ${ENGINE_PROFILE.pass2.nodes}`);
    const top = lines[0];
    if (!top) continue;
    raw.lines[ply] = { pv: top.pv.slice(0, 12), accept: acceptMoves(lines.map((l) => ({ uci: l.pv[0] as string, eval: fromEngineScore(l.score, mover) })), mover) };
  }
  return raw;
}

const ids = process.argv.slice(2);
const engine = new Uci();
await engine.init({ Threads: 1, Hash: ENGINE_PROFILE.hashMb });
for (const id of ids) {
  const t = Date.now();
  const raw = await analyse(engine, id);
  // Read again right before writing: the file is small and another run may have added a game.
  const all = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, "utf8")) as Record<string, RawAnalysis>) : {};
  all[id] = raw;
  const sorted = Object.keys(all).sort().map((k) => `${JSON.stringify(k)}: ${JSON.stringify(all[k])}`);
  writeFileSync(OUT, `{\n${sorted.join(",\n")}\n}\n`);
  console.log(`${id}: ${raw.evals.length - 1} plies in ${Math.round((Date.now() - t) / 1000)} s`);
}
engine.quit();
