// Test kit (integration tests only; never imported by app code): one rated game through the live path, exactly as the P9
// socket creates and finishes it (phase-09 plan 5.7 "Rated finish", 8.6):
//   1. the players' effective ratings (@repo/domain/ratings getEffectiveRatings: the row, else the seed rule, else
//      1500 / 350) → `createMatchedGame` (@repo/db/live, ONE statement: games + both game_players with ratingBefore and
//      the pair cap);
//   2. the finish: the effective ratings again, both inflated to the game's start (`games.startedAt`, game-core
//      `inflateForIdle`), `updateBothAfterGame` with the start's handicap, then `finishGame` with the P9 fragment (both
//      player_ratings rows in the same statement; the seed anchors on a pool's first row).
// Used by recompute.int.test.ts, test/api/socket-token.int.test.ts and lib/home/rating-line.int.test.ts.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Chess } from "chess.js";
import { Prisma } from "@repo/db";
import { createMatchedGame, finishGame, ratedRowsOf, type FinishRatingSide, type SqlClient } from "@repo/db/live";
import { getEffectiveRatings } from "@repo/domain/ratings/getEffectiveRatings";
import { GAME } from "@repo/game-core/rating";
import { updateBothAfterGame, type GameScore, type RatingUpdate } from "@repo/game-core/rating/game";
import { inflateForIdle } from "@repo/game-core/rating/inactivity";
import type { EffectiveRating, SeedPool } from "@repo/game-core/rating/seed";
import { ratingPoolOf, timeClassOf } from "@repo/game-core/rules/timeClass";

export const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** How a game ended: a real game's moves and result (or a short legal line from a legend position). */
export interface GameEnd {
  moves: string;
  moveClocksMs: number[] | null;
  plyCount: number;
  fen: string;
  endMethod: string;
  outcome: "WHITE" | "BLACK" | "DRAW";
  pgn: string | null;
  whiteTimeMs: number | null;
  blackTimeMs: number | null;
}

const require = createRequire(import.meta.url);

const LICHESS_END: Record<string, string> = {
  mate: "CHECKMATE",
  resign: "RESIGNATION",
  outoftime: "TIMEOUT",
  timeout: "TIMEOUT",
  draw: "AGREEMENT",
  stalemate: "STALEMATE",
};

/**
 * The real games of @repo/chess-fixtures (import/lichess/knightowl88/games.ndjson: a member's Lichess export), replayed
 * with chess.js into the finish's shape (UCI moves, final FEN, result, end method). Used when the database has too few
 * finished games of its own (a CI-shaped database without db-setup's realistic data).
 */
export function fixtureGameEnds(): GameEnd[] {
  const raw = readFileSync(require.resolve("@repo/chess-fixtures/import/lichess/knightowl88/games.ndjson"), "utf8");
  const out: GameEnd[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    let g: { variant?: string; status?: string; winner?: "white" | "black"; moves?: string };
    try {
      g = JSON.parse(line) as typeof g;
    } catch {
      continue; // the fixture keeps one deliberately malformed export line (the importer's parser test)
    }
    const method = g.status ? LICHESS_END[g.status] : undefined;
    if (g.variant !== "standard" || !method || !g.moves) continue;
    const chess = new Chess();
    const uci: string[] = [];
    for (const san of g.moves.split(" ")) {
      const m = chess.move(san);
      uci.push(`${m.from}${m.to}${m.promotion ?? ""}`);
    }
    if (uci.length < 2) continue;
    out.push({
      moves: uci.join(" "),
      moveClocksMs: null,
      plyCount: uci.length,
      fen: chess.fen(),
      endMethod: method,
      outcome: g.winner === "white" ? "WHITE" : g.winner === "black" ? "BLACK" : "DRAW",
      pgn: chess.pgn(),
      whiteTimeMs: null,
      blackTimeMs: null,
    });
  }
  return out;
}

/**
 * Real game ends: the database's finished, unrated standard-start games (db-setup's perf-archive: real CC0 Lichess games
 * graded by the worker's code), topped up with the fixture games when the database has fewer than 50.
 */
export async function realGameEnds(db: SqlClient, limit = 300): Promise<GameEnd[]> {
  const rows = await db.$queryRaw<GameEnd[]>(Prisma.sql`
    SELECT moves, "moveClocksMs", "plyCount", fen, "endMethod"::text AS "endMethod", outcome::text AS outcome, pgn,
           "whiteTimeMs", "blackTimeMs"
      FROM games
     WHERE status = 'COMPLETED' AND outcome IS NOT NULL AND "endMethod" IS NOT NULL AND moves IS NOT NULL
       AND "plyCount" >= 2 AND "startingFen" = ${INITIAL_FEN} AND NOT rated
     ORDER BY id LIMIT ${limit}`);
  return rows.length >= 50 ? rows : [...rows, ...fixtureGameEnds()];
}

export interface Player {
  id: bigint;
  name: string;
}

export interface PlayRatedGame {
  white: Player;
  black: Player;
  initialSeconds: number;
  incrementSeconds: number;
  end: GameEnd;
  /** The start position (default: the standard start) and its White edge in Elo (0 for the standard start). */
  startingFen?: string;
  chessPositionId?: bigint | null;
  edgeWhite?: number;
  /** The game's end; default now (≥ the start + 1 ms). */
  endedAt?: Date;
}

export interface PlayedGame {
  id: bigint;
  pool: SeedPool;
  rated: boolean;
  startedAt: Date;
  endedAt: Date;
}

function finishSide(e: EffectiveRating, userId: bigint, u: RatingUpdate, endedAt: Date): FinishRatingSide {
  const seed = e.source === "seed";
  return {
    userId,
    rating: u.rating,
    rd: u.rd,
    volatility: u.vol,
    games: u.games,
    peak: u.peak,
    peakAt: endedAt,
    seededFrom: seed ? (e.seededFrom as FinishRatingSide["seededFrom"]) : null,
    seedRating: seed ? e.rating : null,
    seedRd: seed ? e.rd : null,
    ratingAfter: u.after,
    ratingDelta: u.delta,
  };
}

/**
 * Creates and finishes one game. `owner` reads the effective ratings (what the web's viewer statement / the token give
 * the socket); `socket` writes as the socket does (pass the replay_realtime client to exercise its grants). A pair past
 * its daily cap gets a casual game: finished without ratings.
 */
export async function playRatedGame(owner: SqlClient, socket: SqlClient, g: PlayRatedGame): Promise<PlayedGame> {
  const pool = ratingPoolOf(timeClassOf({ initialSeconds: g.initialSeconds, incrementSeconds: g.incrementSeconds })) as SeedPool;
  const startingFen = g.startingFen ?? INITIAL_FEN;
  const pre = await getEffectiveRatings(owner, [g.white.id, g.black.id]);
  const startsAt = new Date(Date.now() + 3_000);
  const created = await createMatchedGame(socket, {
    white: { userId: g.white.id, name: g.white.name, rating: Math.round(pre.get(g.white.id)!.pools[pool].rating) },
    black: { userId: g.black.id, name: g.black.name, rating: Math.round(pre.get(g.black.id)!.pools[pool].rating) },
    initialSeconds: g.initialSeconds,
    incrementSeconds: g.incrementSeconds,
    startingFen,
    chessPositionId: g.chessPositionId ?? null,
    ratedEligible: true,
    startsAt,
    joinDeadline: new Date(startsAt.getTime() + 20_000),
  });
  const startedAt = (await owner.$queryRaw<{ s: Date }[]>(Prisma.sql`SELECT "startedAt" AS s FROM games WHERE id = ${created.id}`))[0]!.s;
  const endedAt = g.endedAt ?? new Date(Math.max(Date.now(), startedAt.getTime() + 1));
  const e = g.end;
  const input = {
    gameId: created.id,
    moves: e.moves,
    clocksMs: e.moveClocksMs ?? [],
    plyCount: e.plyCount,
    fen: e.fen,
    whiteTimeMs: e.whiteTimeMs,
    blackTimeMs: e.blackTimeMs,
    method: e.endMethod as "RESIGNATION",
    winner: e.outcome === "WHITE" ? ("w" as const) : e.outcome === "BLACK" ? ("b" as const) : null,
    pgn: e.pgn,
    endedAt,
  };
  if (!created.rated) {
    await finishGame(socket, input);
    return { id: created.id, pool, rated: false, startedAt, endedAt };
  }
  const now = await getEffectiveRatings(owner, [g.white.id, g.black.id]);
  const ew = now.get(g.white.id)!.pools[pool];
  const eb = now.get(g.black.id)!.pools[pool];
  const state = (x: EffectiveRating) => ({ rating: x.rating, rd: x.rd, vol: x.volatility, games: x.games, peak: x.peak });
  const at = startedAt.getTime();
  const wIn = inflateForIdle(state(ew), (ew.updatedAt ?? startedAt).getTime(), at, GAME);
  const bIn = inflateForIdle(state(eb), (eb.updatedAt ?? startedAt).getTime(), at, GAME);
  const score: GameScore = e.outcome === "WHITE" ? 1 : e.outcome === "BLACK" ? 0 : 0.5;
  const up = updateBothAfterGame(wIn, bIn, score, g.edgeWhite ?? 0, GAME);
  const result = await finishGame(socket, {
    ...input,
    ratings: { pool, w: finishSide(ew, g.white.id, up.w, endedAt), b: finishSide(eb, g.black.id, up.b, endedAt) },
  });
  if (!result.finished || ratedRowsOf(result) !== 2) {
    throw new Error(`rated finish of game ${created.id}: finished ${result.finished}, rated rows ${ratedRowsOf(result)}`);
  }
  return { id: created.id, pool, rated: true, startedAt, endedAt };
}

/** Deletes the games of these members and the members (cascades their rating rows). */
export async function deleteMembersAndGames(db: SqlClient, ids: readonly bigint[]): Promise<void> {
  const games = (
    await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT DISTINCT "gameId" AS id FROM game_players WHERE "userId" = ANY(${[...ids]}::bigint[])`)
  ).map((g) => g.id);
  await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "gameId" = ANY(${games}::bigint[]) OR "userId" = ANY(${[...ids]}::bigint[])`);
  await db.$executeRaw(Prisma.sql`DELETE FROM game_players WHERE "gameId" = ANY(${games}::bigint[])`);
  await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE id = ANY(${games}::bigint[])`);
  await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${[...ids]}::bigint[])`);
}
