// The role-aware game snapshot (phase-02 plan §5.1, §7.1.2). ONE statement after the viewer: `games` by its unique
// ref, LEFT JOIN of both players' `users` (ref, name, avatar) and the parent game's ref for rematches. `gameData`,
// `pgn` and every billing or email column are never read. The display snapshot columns (whiteName/whiteRating/…,
// written at creation and by the backfill) supply names and ratings for the bot side, legacy rows and deleted users.
//
// Used by the RSC page (`getGameSnapshot`, React cache()), GET /api/games/[ref], and the bot routes (checkpoint,
// complete, PGN read the same row through `readGameRow`).
//
// P12 (phase-12 plan §5.5, D12-11): a game of a v3 arena (`games."tournamentId"` set, the tournament has a slug) gets
// `GameState.tournament` from ONE more indexed read, on tournament games only (`arenaBlockSql`).
import { cache } from "react";
import { Prisma } from "@repo/db";
import { buildPgn } from "@repo/game-core/pgn";
import { pgnSiteOrigin } from "./site-origin";
import type { GameTournamentInfo } from "@repo/contracts/socket/game";
import { rankOrderSql } from "@repo/domain/tournaments/ranking";
import { endMethodFromDb, snapshotOf, winnerFromOutcome, type GameRecord, type GameSnapshot } from "@repo/game-core/snapshot";
import { ApiError } from "@/lib/api/api-error";
import { prisma } from "@/lib/prisma";
import type { PrismaClient } from "@repo/db";
import { isFinishedStatus, roleIn, type GameRole } from "./access.server";

export type GamesDb = {
  $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T>;
  $executeRaw(query: Prisma.Sql): PromiseLike<number>;
};

/** The client methods rawDb() needs (PrismaClient, an extended client, or an interactive-transaction client). */
export type UnsafeRawClient = {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): PromiseLike<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): PromiseLike<number>;
};

/**
 * A GamesDb (the `SqlClient` shape of @repo/db/games and @repo/db/live) over the client's *Unsafe raw methods. Next
 * bundles @repo/db's generated client apart from the one lib/prisma extends, and Prisma's query-extension argument
 * clone only recognises Sql objects of its own runtime copy: a foreign `Prisma.Sql` loses its `text` getter and fails
 * with "Argument `query` is missing". Sending `(sql.text, ...sql.values)` avoids the class check; the statement stays
 * fully parameterised ($1, $2, …). Every web caller of a Prisma.Sql statement goes through this.
 */
export function rawDb(db: UnsafeRawClient): GamesDb {
  return {
    $queryRaw: <T>(sql: Prisma.Sql) => db.$queryRawUnsafe<T>(sql.text, ...sql.values),
    $executeRaw: (sql: Prisma.Sql) => db.$executeRawUnsafe(sql.text, ...sql.values),
  };
}

/**
 * Statements run in order inside ONE transaction, each returning its rows (Prisma's batch `$transaction`). In READ
 * COMMITTED each statement takes its own snapshot, so a statement after a lock sees what the lock waited for.
 */
export type SqlTransaction = (statements: readonly Prisma.Sql[]) => Promise<unknown[][]>;

/** A SqlTransaction over a Prisma client (the same *Unsafe path as rawDb, for the same Sql-class reason). */
export function rawTransaction(db: Pick<PrismaClient, "$transaction" | "$queryRawUnsafe">): SqlTransaction {
  return async (statements) =>
    (await db.$transaction(statements.map((s) => db.$queryRawUnsafe<unknown[]>(s.text, ...s.values)))) as unknown[][];
}

/** One `games` row as the services read it (BigInt ids stay server-side; never serialised). */
export type GameRow = {
  id: bigint;
  referenceId: string;
  status: GameRecord["status"];
  mode: GameRecord["mode"];
  rated: boolean;
  timeClass: GameRecord["timeClass"];
  /** NULL once the creator deleted their account (C3, P10: games."creatorId" ON DELETE SET NULL). */
  creatorId: bigint | null;
  opponentId: bigint | null;
  whitePlayerId: bigint | null;
  blackPlayerId: bigint | null;
  botElo: number | null;
  chessPositionId: bigint | null;
  openingId: bigint | null;
  startingFen: string;
  startPly: number;
  studySeconds: number;
  moves: string;
  moveClocksMs: number[] | null;
  plyCount: number;
  fen: string | null;
  initialTimeSeconds: number;
  incrementSeconds: number;
  whiteTimeMs: number | null;
  blackTimeMs: number | null;
  clockRunning: string | null;
  phase: GameRecord["phase"];
  phaseEndsAt: Date | null;
  lastMoveAt: Date | null;
  endMethod: GameRecord["endMethod"];
  outcome: GameRecord["outcome"];
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  meta: unknown;
  whiteName: string | null;
  blackName: string | null;
  whiteRating: number | null;
  blackRating: number | null;
  rematchOfRef: string | null;
  wRef: string | null;
  wName: string | null;
  wAvatar: string | null;
  bRef: string | null;
  bName: string | null;
  bAvatar: string | null;
  /** P8 (phase-08 §7.3): the series number of a legend practice game (M8 `games."seriesNo"`). */
  seriesNo?: number;
  /** P8: the started-from position's slug (legend practice games; null otherwise). */
  positionSlug?: string | null;
  /** P12: the arena of a tournament game (null otherwise). */
  tournamentId?: bigint | null;
};

/** The snapshot read: one statement by the unique ref. */
export function gameRowSql(ref: string): Prisma.Sql {
  return Prisma.sql`
    SELECT g.id, g."referenceId", g.status::text AS status, g.mode::text AS mode, g.rated,
           g."timeClass"::text AS "timeClass", g."creatorId", g."opponentId", g."whitePlayerId", g."blackPlayerId",
           g."botElo", g."chessPositionId", g."openingId", g."startingFen", g."startPly", g."studySeconds", g.moves, g."moveClocksMs", g."plyCount", g.fen,
           g."initialTimeSeconds", g."incrementSeconds", g."whiteTimeMs", g."blackTimeMs", g."clockRunning",
           g.phase::text AS phase, g."phaseEndsAt", g."lastMoveAt", g."endMethod"::text AS "endMethod",
           g.outcome::text AS outcome, g."startedAt", g."completedAt", g."createdAt", g."updatedAt", g.meta,
           g."whiteName", g."blackName", g."whiteRating", g."blackRating",
           r."referenceId" AS "rematchOfRef",
           wu."referenceId" AS "wRef", wu.name AS "wName", wu."profilePictureUrl" AS "wAvatar",
           bu."referenceId" AS "bRef", bu.name AS "bName", bu."profilePictureUrl" AS "bAvatar",
           g."seriesNo", cp.slug AS "positionSlug", g."tournamentId"
      FROM games g
      LEFT JOIN users wu ON wu.id = g."whitePlayerId"
      LEFT JOIN users bu ON bu.id = g."blackPlayerId"
      LEFT JOIN games r ON r.id = g."rematchOfId"
      LEFT JOIN chess_positions cp ON cp.id = g."chessPositionId"
     WHERE g."referenceId" = ${ref}
     LIMIT 1`;
}

export async function readGameRow(db: GamesDb, ref: string): Promise<GameRow | null> {
  const rows = await db.$queryRaw<GameRow[]>(gameRowSql(ref));
  const row = rows[0];
  return row && typeof row.referenceId === "string" ? row : null;
}

const ms = (d: Date | string | null | undefined): number | null => (d == null ? null : new Date(d).getTime());

/** The meta fields the snapshot reads, taken leniently (a stale sweep may have merged `abortedBy` into a null meta). */
export function looseMeta(raw: unknown): GameRecord["meta"] {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const out: NonNullable<GameRecord["meta"]> = {};
  if (typeof m.header === "string") out.header = m.header;
  if (Array.isArray(m.prefixSan) && m.prefixSan.every((s) => typeof s === "string")) out.prefixSan = m.prefixSan as string[];
  if (typeof m.prefixStartMoveNo === "number") out.prefixStartMoveNo = m.prefixStartMoveNo;
  if (m.position && typeof m.position === "object") out.position = m.position as NonNullable<GameRecord["meta"]>["position"];
  if (typeof m.rev === "number") out.rev = m.rev;
  // P9 `meta.source`: the header's "· rated" / "· casual" (2026-12-15 staging: the first paint of a capped friend game
  // read "FRIEND GAME · 5+3" until the socket's state said "CASUAL", because the page's snapshot dropped it).
  if (m.source === "queue" || m.source === "challenge") out.source = m.source;
  if (m.drawOffers && typeof m.drawOffers === "object") out.drawOffers = m.drawOffers as { w: number; b: number };
  if (m.abortedBy === "w" || m.abortedBy === "b" || m.abortedBy === "timeout" || m.abortedBy === "stale" || m.abortedBy === "no_show") {
    out.abortedBy = m.abortedBy;
  }
  return out;
}

/** The plain record game-core maps (dates → epoch ms, no BigInt). */
export function recordOf(row: GameRow): GameRecord {
  return {
    referenceId: row.referenceId,
    status: row.status,
    mode: row.mode,
    rated: row.rated,
    timeClass: row.timeClass,
    startingFen: row.startingFen,
    startPly: row.startPly,
    studySeconds: row.studySeconds,
    moves: row.moves ?? "",
    moveClocksMs: row.moveClocksMs ?? [],
    fen: row.fen,
    initialTimeSeconds: row.initialTimeSeconds,
    incrementSeconds: row.incrementSeconds,
    whiteTimeMs: row.whiteTimeMs,
    blackTimeMs: row.blackTimeMs,
    clockRunning: row.clockRunning,
    phase: row.phase,
    phaseEndsAt: ms(row.phaseEndsAt),
    lastMoveAt: ms(row.lastMoveAt),
    endMethod: row.endMethod,
    outcome: row.outcome,
    completedAt: ms(row.completedAt),
    updatedAt: ms(row.updatedAt) ?? 0,
    botElo: row.botElo,
    rematchOfRef: row.rematchOfRef,
    // fix-r15: who created a friend game (the other side joined through the link).
    creatorSide:
      row.creatorId == null ? null : row.creatorId === row.whitePlayerId ? "w" : row.creatorId === row.blackPlayerId ? "b" : null,
    meta: looseMeta(row.meta),
    white: row.wRef ? { ref: row.wRef, name: row.wName ?? row.whiteName ?? "", avatarUrl: row.wAvatar, rating: row.whiteRating } : null,
    black: row.bRef ? { ref: row.bRef, name: row.bName ?? row.blackName ?? "", avatarUrl: row.bAvatar, rating: row.blackRating } : null,
    whiteName: row.whiteName,
    blackName: row.blackName,
    whiteRating: row.whiteRating,
    blackRating: row.blackRating,
  };
}

export type SnapshotRead = { row: GameRow; role: GameRole; snapshot: GameSnapshot };

/**
 * The row, the viewer's role and the snapshot (player view or the spectator projection). Null for an unknown ref and
 * for a viewer who may not see the game (a bot game of someone else): the caller answers 404 either way, so the
 * existence of a private game is not leaked.
 */
export async function loadGameSnapshot(
  db: GamesDb,
  ref: string,
  viewerId: bigint | null | undefined,
  nowMs: number,
): Promise<SnapshotRead | null> {
  const row = await readGameRow(db, ref);
  if (!row) return null;
  const role = roleIn(row, viewerId);
  if (role.role === "none") return null;
  const snapshot = snapshotOf(
    recordOf(row),
    role.role === "player" ? { role: "player", ...(role.color ? { color: role.color } : {}) } : { role: "spectator" },
    nowMs,
  );
  // P8 (phase-08 §7.3, IC §0.13/§0.17): a legend practice game carries `legend` and, fresh, the D8-8 study phase.
  if (row.mode === "LEGEND_BOT") return { row, role, snapshot: await (await import("./legend.server")).legendSnapshotPatch(row, snapshot, nowMs) };
  // P12: the arena strip / result line of a tournament game.
  if (row.mode === "TOURNAMENT" && row.tournamentId != null) {
    const viewer = role.role === "player" && viewerId != null ? viewerId : null;
    const tournament = await readArenaBlock(db, row.tournamentId, row.id, viewer, snapshot.phase === "ended", nowMs);
    if (tournament !== undefined) return { row, role, snapshot: withArenaBlock(snapshot, tournament) };
  }
  return { row, role, snapshot };
}

// ── P12: the arena block (phase-12 plan §5.5) ──────────────────────────────────────────────────────────────────────

/** The rank window of TOU-6/TOU-7 and the socket mirror (D12-13: score desc, fewer games, earlier join). */
const RANK_ORDER = Prisma.raw(`ROW_NUMBER() OVER (ORDER BY ${rankOrderSql("p")})`);

export type ArenaGameSnapshot = GameSnapshot & { tournament?: GameTournamentInfo | null };

function withArenaBlock(snapshot: GameSnapshot, tournament: GameTournamentInfo | null): ArenaGameSnapshot {
  return { ...snapshot, tournament };
}

/**
 * One statement: the tournament (v3 arenas only: `slug IS NOT NULL`), its active participants ranked by the rank index
 * order (the same window as TOU-6/TOU-7 and the socket mirror), the viewer's participant row and the viewer's
 * `game_players` row of this game. Spectators pass `viewerId = null` (no place, no points, like the socket's block).
 */
export function arenaBlockSql(tournamentId: bigint, gameId: bigint, viewerId: bigint | null): Prisma.Sql {
  return Prisma.sql`
    WITH t AS (SELECT id, slug, name, "endsAt" FROM tournaments WHERE id = ${tournamentId}::bigint AND slug IS NOT NULL),
    r AS (
      SELECT p."userId", p.score, p.fire, p."gamesPlayed", p."finalRank", ${RANK_ORDER} AS rank
        FROM tournament_participants p JOIN t ON p."tournamentId" = t.id
       WHERE p."withdrawnAt" IS NULL)
    SELECT t.slug, t.name, t."endsAt", (SELECT count(*) FROM r)::int AS "of",
           me.rank::int AS rank, me."finalRank"::int AS "finalRank", me.score::int AS score, me.fire,
           me."gamesPlayed"::int AS "gamesPlayed",
           gp."tournamentPoints"::int AS "gamePoints", gp."tournamentFire" AS "gameFire"
      FROM t
      LEFT JOIN r me ON me."userId" = ${viewerId}::bigint
      LEFT JOIN game_players gp ON gp."gameId" = ${gameId}::bigint AND gp."userId" = ${viewerId}::bigint`;
}

type ArenaBlockRow = {
  slug: string;
  name: string;
  endsAt: Date | string | null;
  of: number;
  rank: number | null;
  finalRank: number | null;
  score: number | null;
  fire: boolean | null;
  gamesPlayed: number | null;
  gamePoints: number | null;
  gameFire: boolean | null;
};

/**
 * `GameState.tournament` from the arena row (pure; arenaBlockSql's row). undefined = no block at all (a legacy arena
 * without a slug: the field is left out, as the socket does); null = an arena that has not started (no `endsAt`).
 *
 * While the game runs, `place`/`points`/`fire` are the viewer's arena place and totals: every participant is ranked
 * (the standings window, 0 points before a first scored game: plan §4.6 "YOU'RE 3RD · 14 PTS", verify-1 UI finding 4);
 * null only for a viewer who is not a participant. For
 * a game that has ended, the card's values: `points`/`fire` are this game's `game_players."tournamentPoints"` /
 * `"tournamentFire"` (null points: the game was not scored, e.g. aborted or after the finalize) and `place` is the
 * final rank once frozen, else the live rank (§5.5 "On a reload after the end").
 */
export function arenaBlockOf(row: ArenaBlockRow | undefined, ended: boolean, nowMs: number): GameTournamentInfo | null | undefined {
  if (!row || typeof row.slug !== "string") return undefined;
  const endsAt = ms(row.endsAt);
  if (endsAt === null) return null;
  const rank = row.finalRank !== null ? Number(row.finalRank) : row.rank !== null ? Number(row.rank) : null;
  return {
    slug: row.slug,
    name: row.name.slice(0, 100),
    endsAt,
    arenaClosed: nowMs >= endsAt,
    place: rank,
    of: Number(row.of),
    points: ended ? (row.gamePoints === null ? null : Number(row.gamePoints)) : row.score === null ? null : Number(row.score),
    fire: ended ? row.gameFire === true : row.fire === true,
  };
}

async function readArenaBlock(
  db: GamesDb,
  tournamentId: bigint,
  gameId: bigint,
  viewerId: bigint | null,
  ended: boolean,
  nowMs: number,
): Promise<GameTournamentInfo | null | undefined> {
  const rows = await db.$queryRaw<ArenaBlockRow[]>(arenaBlockSql(tournamentId, gameId, viewerId));
  return arenaBlockOf(rows[0], ended, nowMs);
}

/**
 * The RSC entry (plan §5.1): one query after the viewer, memoised per request with React cache(). Null → notFound().
 * Membership is decided by the page (requireMemberPage with `allowLapsedLivePlayer`).
 */
export const getGameSnapshot = cache(async (ref: string, viewer: { id: bigint } | null, nowMs?: number): Promise<GameSnapshot | null> => {
  return (await getGameRead(ref, viewer, nowMs))?.snapshot ?? null;
});

/** The same read with the row (memoised per request): the page also needs the started-from position's slug (fix-r6). */
export const getGameRead = cache(async (ref: string, viewer: { id: bigint } | null, nowMs?: number): Promise<SnapshotRead | null> => {
  if (!viewer) return null;
  return loadGameSnapshot(rawDb(prisma), ref, viewer.id, nowMs ?? Date.now());
});

/** ETag of a finished game's snapshot (`private-etag` tier): stable until the row changes. */
export function snapshotEtag(snapshot: Pick<GameSnapshot, "ref" | "updatedAt">, role: GameRole["role"]): string {
  return `g-${snapshot.ref}-${snapshot.updatedAt}-${role === "spectator" ? "s" : "p"}`;
}

/** `{ siteOrigin }` for buildPgn when this deployment has a configured site (lib/games/site-origin.ts). */
function siteOriginTag(): { siteOrigin?: string } {
  const siteOrigin = pgnSiteOrigin();
  return siteOrigin ? { siteOrigin } : {};
}

/** The PGN download read (plan §7.1.5): players only, finished games only. */
export async function readGamePgn(db: GamesDb, ref: string, viewerId: bigint): Promise<string> {
  const rows = await db.$queryRaw<(GameRow & { pgn: string | null })[]>(Prisma.sql`
    SELECT g.id, g."referenceId", g.status::text AS status, g.mode::text AS mode, g."creatorId", g."opponentId",
           g."whitePlayerId", g."blackPlayerId", g."startingFen", g.moves, g."moveClocksMs", g."initialTimeSeconds",
           g."incrementSeconds", g."timeClass"::text AS "timeClass", g."endMethod"::text AS "endMethod",
           g.outcome::text AS outcome, g."startedAt", g."createdAt", g."whiteName", g."blackName", g."botElo", g.pgn
      FROM games g WHERE g."referenceId" = ${ref} LIMIT 1`);
  const row = rows[0];
  if (!row || typeof row.referenceId !== "string") throw new ApiError("not_found");
  const role = roleIn(row, viewerId);
  if (role.role !== "player") throw new ApiError(role.role === "spectator" ? "forbidden" : "not_found");
  if (!isFinishedStatus(row.status)) throw new ApiError("conflict", { details: { reason: "not_finished" } });
  if (row.pgn) return row.pgn;
  // Aborted and some legacy rows have no stored PGN: build it from the columns (never stored here; GETs do not write).
  const method = endMethodFromDb(row.endMethod);
  const untimed = row.timeClass === "UNTIMED";
  return buildPgn({
    ref: row.referenceId,
    mode: row.mode === "BOT" || row.mode === "LEGEND_BOT" ? "BOT" : row.mode === "ONLINE" || row.mode === "TOURNAMENT" ? row.mode : "FRIEND",
    date: new Date(row.startedAt ?? row.createdAt).getTime(),
    white: row.whiteName ?? "White",
    black: row.blackName ?? "Black",
    startFen: row.startingFen,
    moves: row.moves ?? "",
    clocksMs: untimed ? [] : (row.moveClocksMs ?? []),
    result: method ? { winner: winnerFromOutcome(row.outcome), method } : null,
    tc: untimed ? null : { initialMs: row.initialTimeSeconds * 1000, incrementMs: row.incrementSeconds * 1000 },
    ...siteOriginTag(),
  });
}
