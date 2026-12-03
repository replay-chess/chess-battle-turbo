// A small world for the P10 profile API tests (phase-10 plan §12.2 WP1 rows) on a real Postgres after `prisma migrate
// deploy` (TEST_DATABASE_URL; throwaway local databases only). Real data written by the product's own code:
//   - users with handles (the M10 columns), created like every web test world;
//   - games PLAYED through the live writers the socket uses (P2's `createMatchedGame` + `finishGame`, P9's rated finish):
//     real CC0 Lichess games from @repo/chess-fixtures (P6's persona extract), replayed move by move from the start
//     position, rated with the socket's own Glicko-2 module (`updateBothAfterGame`), spread over the last 90 days, so
//     `game_players."ratingBefore/After/Delta"`, `player_ratings` and `opponentUserId` are exactly what play writes;
//   - linked accounts, blocks and milestones through plain inserts of the rows the product writes (their writers are
//     WP0's persona writer and WP3A's evaluator; the shapes are the schema's).
// No mocks of the database, the DAL or the routes.
import { randomBytes } from "node:crypto";
import { Prisma, PrismaClient } from "@repo/db";
import { createMatchedGame, finishGame } from "@repo/db/live";
import { personaSourceGames, type P06Cell, type P06SourceGame } from "@repo/db/seed/p06-persona-states";
import { updateBothAfterGame } from "@repo/game-core/rating";
import { replay } from "@repo/game-core/rules/chess";

export const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const DAY = 86_400_000;

export type Player = { id: bigint; ref: string; name: string; username: string; email: string };

export function runId(): string {
  return `${Date.now().toString(36).slice(-5)}${randomBytes(2).toString("hex")}`;
}

/** A user with a handle (`<prefix>_<run>`, ≤ 20 chars) and a display name. */
export async function makePlayer(
  db: PrismaClient,
  prefix: string,
  run: string,
  opts: { visibility?: "PUBLIC" | "PRIVATE"; displayName?: string; createdAt?: Date } = {},
): Promise<Player> {
  const username = `${prefix}_${run}`.slice(0, 20);
  const u = await db.user.create({
    data: {
      googleId: `user_p10_${username}`,
      email: `${username}@example.test`,
      name: `Player ${prefix}`,
      code: `P${run.slice(-5)}${prefix.slice(0, 2)}`.toUpperCase(),
      role: "USER",
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    },
    select: { id: true, referenceId: true, name: true, email: true },
  });
  await db.$executeRaw(Prisma.sql`UPDATE users SET username = ${username}, "usernameKey" = ${username.toLowerCase()},
      "displayName" = ${opts.displayName ?? null}, visibility = ${opts.visibility ?? "PUBLIC"}::"ProfileVisibility"
    WHERE id = ${u.id}`);
  return { id: u.id, ref: u.referenceId, name: u.name, username, email: u.email };
}

type RatingRow = { rating: number; rd: number; vol: number; games: number; peak: number | null };

/** Per-user pool state the next rated finish starts from (null = no row yet: the socket's defaults). */
const state = new Map<string, RatingRow | null>();

function stateOf(userId: bigint): RatingRow {
  return state.get(userId.toString()) ?? { rating: 1500, rd: 350, vol: 0.06, games: 0, peak: null };
}

/** The finished-game facts of one source game for the member at `memberColor`. */
function finishOf(g: P06SourceGame): { moves: string; fen: string; plies: number; winner: "w" | "b" | null; method: "checkmate" | "resignation" | "timeout" | "agreement" } {
  const r = replay(INITIAL_FEN, g.uci);
  if (!r.ok) throw new Error(`fixture game ${g.k} does not replay at ply ${r.index}`);
  const winner = g.res === "1-0" ? "w" : g.res === "0-1" ? "b" : null;
  const last = r.sans[r.sans.length - 1] ?? "";
  const method = winner === null ? "agreement" : /#$/.test(last) ? "checkmate" : g.term === "Time forfeit" ? "timeout" : "resignation";
  return { moves: g.uci, fen: r.chess.fen(), plies: r.sans.length, winner, method };
}

export type PlayedGame = { id: bigint; ref: string; endedAt: Date; memberResult: "win" | "draw" | "loss"; fen: string };

/**
 * Plays `count` real blitz games (5+3) of `cell` between `member` and `opponent` through the live writers, oldest first,
 * the newest ending `newestDaysAgo` days ago, one every `spacingDays`. The member takes the colour the source game's
 * member had. Rated (P9's finish writes both players' rows).
 */
export async function playGames(
  db: PrismaClient,
  member: Player,
  opponent: Player,
  opts: { cell?: P06Cell; count: number; skip?: number; newestDaysAgo?: number; spacingDays?: number; now?: Date },
): Promise<PlayedGame[]> {
  const pool = personaSourceGames()[opts.cell ?? "1500:BLITZ"].slice(opts.skip ?? 0, (opts.skip ?? 0) + opts.count);
  if (pool.length < opts.count) throw new Error(`the extract has only ${pool.length} games in that cell`);
  const now = opts.now ?? new Date();
  const out: PlayedGame[] = [];
  for (let i = 0; i < pool.length; i++) {
    const g = pool[i]!;
    const f = finishOf(g);
    const white = g.c === "w" ? member : opponent;
    const black = g.c === "w" ? opponent : member;
    const ws = stateOf(white.id);
    const bs = stateOf(black.id);
    const fromRowW = state.get(white.id.toString()) != null;
    const fromRowB = state.get(black.id.toString()) != null;
    const daysAgo = (opts.newestDaysAgo ?? 0) + (pool.length - 1 - i) * (opts.spacingDays ?? 2);
    const endedAt = new Date(now.getTime() - daysAgo * DAY - (pool.length - i) * 60_000);
    const startsAt = new Date(endedAt.getTime() - 10 * 60_000);
    const created = await createMatchedGame(db, {
      white: { userId: white.id, name: white.name.slice(0, 40), rating: Math.round(ws.rating) },
      black: { userId: black.id, name: black.name.slice(0, 40), rating: Math.round(bs.rating) },
      initialSeconds: 300,
      incrementSeconds: 3,
      startingFen: INITIAL_FEN,
      ratedEligible: true,
      startsAt,
      joinDeadline: new Date(startsAt.getTime() + 15_000),
    });
    const score = f.winner === "w" ? 1 : f.winner === "b" ? 0 : 0.5;
    const up = updateBothAfterGame(
      { rating: ws.rating, rd: ws.rd, vol: ws.vol, games: ws.games, peak: ws.peak },
      { rating: bs.rating, rd: bs.rd, vol: bs.vol, games: bs.games, peak: bs.peak },
      score as 0 | 0.5 | 1,
    );
    const side = (p: Player, before: RatingRow, u: (typeof up)["w"], fromRow: boolean) => ({
      userId: p.id,
      rating: u.rating,
      rd: u.rd,
      volatility: u.vol,
      games: u.games,
      peak: u.peak,
      peakAt: u.peak > (before.peak ?? 0) ? endedAt : null,
      seededFrom: null,
      seedRating: fromRow ? null : 1500,
      seedRd: fromRow ? null : 350,
      ratingAfter: Math.round(u.rating),
      ratingDelta: Math.round(u.rating) - Math.round(before.rating),
      fromRow,
    });
    await finishGame(db, {
      gameId: created.id,
      moves: f.moves,
      clocksMs: [],
      plyCount: f.plies,
      fen: f.fen,
      whiteTimeMs: 120_000,
      blackTimeMs: 120_000,
      method: f.method,
      winner: f.winner,
      pgn: null,
      endedAt,
      ratings: { pool: "BLITZ", w: side(white, ws, up.w, fromRowW), b: side(black, bs, up.b, fromRowB) },
    } as Parameters<typeof finishGame>[1]);
    state.set(white.id.toString(), { rating: up.w.rating, rd: up.w.rd, vol: up.w.vol, games: up.w.games, peak: up.w.peak });
    state.set(black.id.toString(), { rating: up.b.rating, rd: up.b.rd, vol: up.b.vol, games: up.b.games, peak: up.b.peak });
    const memberResult = f.winner === null ? "draw" : f.winner === g.c ? "win" : "loss";
    out.push({ id: created.id, ref: created.ref, endedAt, memberResult, fen: f.fen });
  }
  return out;
}

/** A linked Chess.com account with ratings (the P4 row shape; RatingsV1 JSON). */
export async function linkChesscom(db: PrismaClient, p: Player, blitz: number): Promise<void> {
  await db.$executeRaw(Prisma.sql`INSERT INTO linked_accounts ("userId", provider, "externalId", username, "usernameLower", status,
      "importState", ratings, "linkedAt", "updatedAt")
    VALUES (${p.id}, 'CHESSCOM'::"ChessProvider", ${`cc-${p.ref}`}, ${p.username}, ${p.username.toLowerCase()}, 'ACTIVE'::"LinkStatus",
      'IDLE'::"ImportState", ${JSON.stringify({ v: 1, blitz: { rating: blitz, best: blitz + 20, games: 300 } })}::jsonb, now(), now())`);
}

/** Cleans one run's users (games first: their FKs set null; game_players cascade with the games). */
export async function cleanPlayers(db: PrismaClient, players: readonly Player[]): Promise<void> {
  const ids = players.map((p) => p.id);
  if (!ids.length) return;
  await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "gameId" IN (SELECT "gameId" FROM game_players WHERE "userId" = ANY(${ids}::bigint[]))`);
  await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE id IN (SELECT "gameId" FROM game_players WHERE "userId" = ANY(${ids}::bigint[]))`);
  await db.$executeRaw(Prisma.sql`DELETE FROM reports WHERE "reporterId" = ANY(${ids}::bigint[]) OR "reportedUserId" = ANY(${ids}::bigint[])`);
  await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${ids}::bigint[])`);
  for (const id of ids) state.delete(id.toString());
}
