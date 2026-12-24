// Plays the arena games of the fixtures: engine against engine at club strength from a famous position, 3+2 clocks.
//   STOCKFISH_JS=… tsx scripts/selfplay.ts     writes data/arena-games.json
import { writeFileSync } from "node:fs";
import { Chess } from "chess.js";
import { FISCHER_FEN, type ArenaGame } from "../src/pool";
import { Uci } from "./uci";

const OPERA_FEN = "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10";
const KASPAROV_FEN = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";
const SHIROV_FEN = "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47";

const plan: { id: string; fen: string; side: "w" | "b"; white: number; black: number }[] = [
  { id: "arena-1", fen: OPERA_FEN, side: "w", white: 1900, black: 1350 },
  { id: "arena-2", fen: OPERA_FEN, side: "b", white: 1450, black: 1700 },
  { id: "arena-3", fen: OPERA_FEN, side: "w", white: 1700, black: 1350 },
  { id: "arena-4", fen: OPERA_FEN, side: "b", white: 1700, black: 1450 },
  { id: "arena-5", fen: FISCHER_FEN, side: "b", white: 1350, black: 1800 },
  { id: "arena-6", fen: KASPAROV_FEN, side: "w", white: 1700, black: 1500 },
  { id: "arena-7", fen: SHIROV_FEN, side: "b", white: 1400, black: 1900 },
];

const engine = new Uci();
await engine.init({ Threads: 1, Hash: 16, UCI_LimitStrength: true });
const out: ArenaGame[] = [];
for (const [n, g] of plan.entries()) {
  const chess = new Chess(g.fen);
  const moves: string[] = [];
  const clocks: number[] = [];
  const left = { w: 180_000, b: 180_000 };
  while (!chess.isGameOver() && moves.length < 160) {
    const side = chess.turn();
    await engine.set({ UCI_Elo: side === "w" ? g.white : g.black });
    const { best } = await engine.go(g.fen, moves, "nodes 60000");
    if (!best) break;
    chess.move({ from: best.slice(0, 2), to: best.slice(2, 4), promotion: best[4] });
    moves.push(best);
    // Invented but repeatable thinking times: 1 to 11 s, less when the clock is low.
    const think = 1000 + ((moves.length * 7919 + n * 104729) % 10_000);
    left[side] = Math.max(4000, left[side] - (left[side] < 40_000 ? think / 4 : think)) + 2000;
    clocks.push(Math.round(left[side]));
  }
  const result = chess.isCheckmate() ? (chess.turn() === "w" ? "0-1" : "1-0") : "1/2-1/2";
  out.push({ id: g.id, startFen: g.fen, startPly: (Number(g.fen.split(" ")[5]) - 1) * 2 + (g.fen.split(" ")[1] === "b" ? 1 : 0), moves: moves.join(" "), clocks, side: g.side, result });
  console.log(g.id, moves.length, result, chess.isGameOver() ? "over" : "cut");
}
engine.quit();
writeFileSync(new URL("../data/arena-games.json", import.meta.url), `[\n${out.map((g) => JSON.stringify(g)).join(",\n")}\n]\n`);
