// "Is the viewer already in a live human game?" (phase-09 plan §4.1 "Game in progress" banner, §5.3 hub and queue
// rows, §6.4 `games_open_idx`). The hub shows "You have a game in progress vs {name}." with Return to Game and
// disables Find Opponent; `/play/online` redirects to the game; accepting a challenge refuses a second game.
//
// ONE statement on the partial index `games_open_idx` (status IN the two open states; the live set is tens of rows),
// the newest game first. Bot and legend-bot games never block (they are the member's own practice). A
// WAITING_FOR_OPPONENT game whose invite has expired (`expiresAt` passed: the legacy friend invite is 1 h and nothing
// sweeps it) is not live; an IN_PROGRESS game is live whatever its `expiresAt` (the legacy matchmaker writes a 60 s
// queue expiry on games that then run for minutes). Timestamps are UTC `timestamp(3)` (interface-check §0.6).
// Server code with an injected client; the cached DAL is lib/data/play.ts.
import { Prisma } from "@repo/db";
import type { Side } from "@repo/contracts/socket/game";
import type { GamesDb } from "@/lib/games/snapshot.server";

/** Human game modes that make the member "busy". */
export const LIVE_GAME_MODES = ["ONLINE", "FRIEND", "TOURNAMENT"] as const;
export type LiveGameMode = (typeof LIVE_GAME_MODES)[number];

export type LiveGame = {
  /** `/game/<ref>`. */
  ref: string;
  mode: LiveGameMode;
  status: "WAITING_FOR_OPPONENT" | "IN_PROGRESS";
  /** The viewer's colour. */
  color: Side;
  /** The other side's display name (the `games` snapshot column), or null while a friend has not joined. */
  opponentName: string | null;
};

export function liveGameSql(userId: bigint, now: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT g."referenceId" AS ref, g.mode::text AS mode, g.status::text AS status,
           CASE WHEN g."whitePlayerId" = ${userId} THEN 'w' ELSE 'b' END AS color,
           CASE WHEN g."whitePlayerId" = ${userId} THEN g."blackName" ELSE g."whiteName" END AS "opponentName"
      FROM games g
     WHERE g.status IN ('WAITING_FOR_OPPONENT', 'IN_PROGRESS')
       AND (g."whitePlayerId" = ${userId} OR g."blackPlayerId" = ${userId})
       AND g.mode IN ('ONLINE', 'FRIEND', 'TOURNAMENT')
       AND (g.status = 'IN_PROGRESS' OR g."expiresAt" > (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'))
     ORDER BY g."createdAt" DESC
     LIMIT 1`;
}

export async function readLiveGameFor(db: GamesDb, userId: bigint, now: Date): Promise<LiveGame | null> {
  const rows = await db.$queryRaw<LiveGame[]>(liveGameSql(userId, now));
  const row = rows[0];
  if (!row) return null;
  const opponentName = row.opponentName?.trim() ? row.opponentName.trim() : null;
  return { ref: row.ref, mode: row.mode, status: row.status, color: row.color === "b" ? "b" : "w", opponentName };
}

// ── The busy rule of every path that creates or joins a human game (fix-b, staging M7) ──────────────────────────────
// "A player is never in two live games" (FIX-3): a member who is PLAYING a human game (IN_PROGRESS, ONLINE / FRIEND /
// TOURNAMENT) cannot start or join another one. The legacy friend create/join and the legacy matchmaker (play-hub-v3
// off) now apply it as the P9 paths do (accept, queue:join, createMatchedGame, rematch). A WAITING invite of one's own
// is not a game being played, and bot / legend-bot games never count. On `games_open_idx` (the status filter keeps the
// partial index's predicate). Callers that pair two members take `liveGameLockSql` first, in the same transaction.

/** One member's game in progress. */
export type PlayingGame = { userId: bigint; ref: string };

export function playingGamesSql(userIds: readonly bigint[], exceptGameId: bigint | null = null): Prisma.Sql {
  const ids = [...new Set(userIds.map(String))].map((x) => BigInt(x));
  if (ids.length === 0) throw new Error("playingGamesSql: no user");
  const list = Prisma.join(ids.map((id) => Prisma.sql`${id}::bigint`));
  return Prisma.sql`
    SELECT g."referenceId" AS ref, g."whitePlayerId" AS w, g."blackPlayerId" AS b
      FROM games g
     WHERE g.status IN ('WAITING_FOR_OPPONENT', 'IN_PROGRESS') AND g.status = 'IN_PROGRESS'
       AND g.mode IN ('ONLINE', 'FRIEND', 'TOURNAMENT')
       AND (g."whitePlayerId" IN (${list}) OR g."blackPlayerId" IN (${list}))
       ${exceptGameId === null ? Prisma.empty : Prisma.sql`AND g.id <> ${exceptGameId}`}
     ORDER BY g."createdAt" DESC
     LIMIT 8`;
}

/** Each listed member's newest game in progress (members who play none are absent). */
export async function readPlayingGames(db: GamesDb, userIds: readonly bigint[], exceptGameId: bigint | null = null): Promise<PlayingGame[]> {
  const rows = await db.$queryRaw<{ ref: string; w: bigint | null; b: bigint | null }[]>(playingGamesSql(userIds, exceptGameId));
  const out: PlayingGame[] = [];
  for (const id of userIds) {
    if (out.some((x) => x.userId === id)) continue;
    const g = rows.find((r) => (r.w !== null && BigInt(r.w) === id) || (r.b !== null && BigInt(r.b) === id));
    if (g) out.push({ userId: id, ref: g.ref });
  }
  return out;
}

/** The legacy routes' 409 body for a busy member (`gameRef` only when it is the caller's own game). */
export function alreadyInGameBody(gameRef: string | null, message = "Finish your current game first.") {
  return { error: message, code: "conflict" as const, details: gameRef ? { reason: "already_in_game" as const, gameRef } : { reason: "already_in_game" as const } };
}
