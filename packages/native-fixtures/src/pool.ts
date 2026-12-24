// The source games of the fixtures: real CC0 games (packages/chess-fixtures/weakness/persona-games.json, Lichess open
// database), the design's game against tal_fan_77, practice games from famous positions, and arena games
// (data/arena-games.json, engine against engine at club strength). Only moves and clocks are used; players, ratings and dates are invented in library.ts.
import { existsSync, readFileSync } from "node:fs";
import { GAME, OPERA, fixtureClocks } from "@repo/contracts/http/fixtures/review";

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
export const FISCHER_FEN = "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17";

export type PoolGame = {
  id: string;
  startFen: string;
  startPly: number;
  /** UCI from startFen. */
  moves: string[];
  /** Remaining ms after each ply; empty = untimed. */
  clocks: number[];
  initialSec: number;
  incSec: number;
  /** The member's side in the source game. */
  side: "w" | "b";
  result: "1-0" | "0-1" | "1/2-1/2";
  /** How it ended when the board does not say it. */
  term: "Normal" | "Time forfeit";
};

type PersonaGame = { k: string; tc: string; c: "w" | "b"; res: PoolGame["result"]; term: PoolGame["term"]; uci: string; clk: number[] };

const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

function persona(): PoolGame[] {
  const file = read("../../chess-fixtures/weakness/persona-games.json") as { cells: Record<string, PersonaGame[]> };
  return Object.values(file.cells)
    .flat()
    .map((g) => {
      const [initial, inc] = g.tc.split("+").map(Number) as [number, number];
      return { id: g.k, startFen: START_FEN, startPly: 0, moves: g.uci.split(" "), clocks: g.clk, initialSec: initial, incSec: inc, side: g.c, result: g.res, term: g.term };
    });
}

/** The Game of the Century position: the bot takes the bishop and the member finds the smothered mate. */
const FISCHER_MATE = "g4e6 c4e6 b6b5 f1g1 c3e2 g1f1 e2g3 f1g1 b5f1 d1f1 g3e2";

const special: PoolGame[] = [
  { id: "design", startFen: START_FEN, startPly: 0, moves: GAME.moves.split(" "), clocks: fixtureClocks(GAME.plies), initialSec: 600, incSec: 0, side: "w", result: "0-1", term: "Normal" },
  { id: "opera", startFen: OPERA.startFen, startPly: 18, moves: OPERA.legendUci.split(" "), clocks: [], initialSec: 0, incSec: 0, side: "w", result: "1-0", term: "Normal" },
  { id: "opera-left", startFen: OPERA.startFen, startPly: 18, moves: OPERA.userUci.split(" "), clocks: [], initialSec: 0, incSec: 0, side: "w", result: "1/2-1/2", term: "Normal" },
  { id: "short", startFen: START_FEN, startPly: 0, moves: "e2e4 e7e5 g1f3".split(" "), clocks: [178_400, 177_900, 176_200], initialSec: 180, incSec: 0, side: "w", result: "0-1", term: "Time forfeit" },
  { id: "fischer", startFen: FISCHER_FEN, startPly: 33, moves: FISCHER_MATE.split(" "), clocks: [], initialSec: 0, incSec: 0, side: "b", result: "0-1", term: "Normal" },
];

export type ArenaGame = { id: string; startFen: string; startPly: number; moves: string; clocks: number[]; side: "w" | "b"; result: PoolGame["result"] };

function arena(): PoolGame[] {
  if (!existsSync(new URL("../data/arena-games.json", import.meta.url))) return [];
  return (read("../data/arena-games.json") as ArenaGame[]).map((g) => ({ ...g, moves: g.moves.split(" "), initialSec: 180, incSec: 2, term: "Normal" as const }));
}

export const POOL: ReadonlyMap<string, PoolGame> = new Map([...special, ...persona(), ...arena()].map((g) => [g.id, g]));

export function poolGame(id: string): PoolGame {
  const g = POOL.get(id);
  if (!g) throw new Error(`no source game "${id}"`);
  return g;
}
