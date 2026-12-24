// Simple, sensible moves for the scripted players: mate when there is one, win material, do not hang pieces, develop.
// Two plies deep on chess.js: a few milliseconds a move.
import type { Chess as ChessType, Move } from "chess.js";
import { webRequire } from "./env";

export const { Chess } = webRequire("chess.js") as { Chess: typeof ChessType };
export type Game = ChessType;

const VALUE: Record<string, number> = { p: 100, n: 310, b: 325, r: 500, q: 900, k: 0 };
const CENTRE = new Set(["d4", "e4", "d5", "e5"]);

export const uciOf = (m: Move): string => m.from + m.to + (m.promotion ?? "");

export function playUci(game: Game, uci: string): Move {
  return game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
}

function gain(m: Move): number {
  return (m.captured ? VALUE[m.captured]! : 0) + (m.promotion ? VALUE[m.promotion]! - 100 : 0);
}

/** The best the opponent can win back at once: a capture, less what a recapture on that square returns. */
function risk(game: Game): number {
  let worst = 0;
  for (const reply of game.moves({ verbose: true })) {
    if (reply.san.endsWith("#")) return 100_000;
    if (!reply.captured && !reply.promotion) continue;
    const defended = game.attackers(reply.to, game.turn() === "w" ? "b" : "w").length > 0;
    worst = Math.max(worst, gain(reply) - (defended ? VALUE[reply.piece]! : 0));
  }
  return worst;
}

const positionKey = (game: Game): string => game.fen().split(" ").slice(0, 4).join(" ");

export function chooseMove(game: Game, seen: ReadonlyMap<string, number> = new Map()): string {
  let best = "";
  let bestScore = -Infinity;
  for (const m of game.moves({ verbose: true })) {
    if (m.san.endsWith("#")) return uciOf(m);
    game.move(m);
    let score = game.isDraw() ? -300 : gain(m) - risk(game);
    score -= 200 * (seen.get(positionKey(game)) ?? 0);
    game.undo();
    if (m.isKingsideCastle() || m.isQueensideCastle()) score += 60;
    else if (m.piece === "k") score -= 40;
    if (CENTRE.has(m.to)) score += 20;
    if ("nb".includes(m.piece) && /[18]$/.test(m.from)) score += 30;
    if (m.piece === "q" && game.moveNumber() < 6) score -= 25;
    if (m.san.endsWith("+")) score += 15;
    if (m.piece === "p" && game.moveNumber() > 25) score += 10 * (m.color === "w" ? Number(m.to[1]) : 9 - Number(m.to[1]));
    score += Math.random() * 12;
    if (score > bestScore) [best, bestScore] = [uciOf(m), score];
  }
  if (!best) throw new Error("no legal move");
  return best;
}

/** Scholar's mate with either colour while it is safe and legal, else a normal move (which takes any mate in one). */
const FAST_MATE = { w: ["e2e4", "f1c4", "d1h5", "d1f3"], b: ["e7e5", "f8c5", "d8h4", "d8f6"] };

export function chooseFastMate(game: Game, seen: ReadonlyMap<string, number>): string {
  const legal = game.moves({ verbose: true });
  const mate = legal.find((m) => m.san.endsWith("#"));
  if (mate) return uciOf(mate);
  if (game.moveNumber() <= 5) {
    for (const uci of FAST_MATE[game.turn()]) {
      const m = legal.find((x) => uciOf(x) === uci);
      if (!m) continue;
      game.move(m);
      const safe = risk(game) < 200;
      game.undo();
      if (safe) return uci;
    }
  }
  return chooseMove(game, seen);
}

export function countPosition(seen: Map<string, number>, game: Game): void {
  const k = positionKey(game);
  seen.set(k, (seen.get(k) ?? 0) + 1);
}
