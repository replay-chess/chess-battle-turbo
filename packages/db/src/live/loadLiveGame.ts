// Socket session load (phase-02 plan 6.4, 9.2): one statement on the first `game:join` of a game that has no
// in-memory session. A reconnect to an existing session makes no query (socket F-19).
//
// Reads only the columns the `replay_realtime` role may read (sql/roles.sql): the game row, the two players' public
// user columns (ref, name, avatar) and the tournament's ref, name and (P12) slug, plus games."tournamentPositionOrder"
// (scripts/roles/socket.p12.sql grants both). No email, billing, gameData or pgn.
//
// P9 (phase-09 plan 6.4, 12.3 item 15): a RATED game also brings both players' player_ratings rows of its pool in the
// same statement (one more LEFT JOIN LATERAL on player_ratings_pkey, ≤ 2 rows; scripts/roles/socket.p9.sql grants the
// SELECT), so the first `game:join` of a challenge game, or a restore after a socket restart, needs no second read to
// compute stakes and the finish values. Unrated games skip the lateral (`g.rated` is false: no index access).
import { Prisma } from "#generated";
import { parseGameMeta, type GameMetaV1 } from "../json/game-meta";
import type {
  GameEndMethod,
  GameStatus,
  GameWinner,
  LiveGameMode,
  LivePhase,
  Side,
  SqlClient,
  TimeClass,
} from "./types";

export interface LivePlayerRecord {
  userId: bigint;
  /** users.referenceId: the identity the socket token carries (`sub`). */
  ref: string;
  /** Display snapshot from the game row, else the user's current name. */
  name: string;
  rating: number | null;
  title: string | null;
  avatarUrl: string | null;
}

/** The rated pool of a game: CLASSICAL-stored 30+0 games rate in RAPID (plan 8.1). */
export type LiveRatedPool = "BULLET" | "BLITZ" | "RAPID";

/** A player's stored rating in the game's pool (player_ratings row), as loadLiveGame reads it. */
export interface LivePoolRating {
  rating: number;
  rd: number;
  volatility: number;
  games: number;
  peak: number | null;
  peakAt: Date | null;
  seededFrom: string | null;
  seedRating: number | null;
  seedRd: number | null;
  updatedAt: Date;
}

/**
 * Both players' rows of a rated game's pool. A side is null when that player has no row yet (no seed and no rated game
 * in the pool): the socket then rates from the effective value it holds (token `r` claim / rating cache, plan 7.7).
 */
export interface LiveGameRatings {
  pool: LiveRatedPool;
  w: LivePoolRating | null;
  b: LivePoolRating | null;
}

export interface LiveGameRecord {
  id: bigint;
  ref: string;
  status: GameStatus;
  /** null only on legacy rows that the backfill has not reached. */
  mode: LiveGameMode | null;
  rated: boolean;
  timeClass: TimeClass | null;
  startingFen: string;
  startPly: number;
  studySeconds: number;
  initialTimeSeconds: number;
  incrementSeconds: number;
  /** Space-separated UCI from startingFen. */
  moves: string;
  moveClocksMs: number[];
  plyCount: number;
  fen: string | null;
  whiteTimeMs: number | null;
  blackTimeMs: number | null;
  clockRunning: Side | null;
  phase: LivePhase | null;
  phaseEndsAt: Date | null;
  lastMoveAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  expiresAt: Date;
  endMethod: GameEndMethod | null;
  outcome: GameWinner | null;
  botElo: number | null;
  /** Legacy columns: who created the row and who joined (bot user for legacy bot games). NULL once that member
   *  deleted their account (C3, P10: games."creatorId" ON DELETE SET NULL). */
  creatorId: bigint | null;
  opponentId: bigint | null;
  rematchOfId: bigint | null;
  /** The parent game's referenceId (GameState.rematchOf), so a rematch child loaded after a restart keeps it. */
  rematchOfRef: string | null;
  chessPositionId: bigint | null;
  openingId: bigint | null;
  /**
   * The game's arena. P12: `slug` (null for a legacy arena until backfill B7; absent in records built without a read,
   * e.g. INT-10's wire) tells the socket an engine arena from a legacy one; `positionOrder` is
   * games."tournamentPositionOrder" (the slot the pairing used, plan §8.6; null for legacy games).
   */
  tournament: { id: bigint; ref: string; name: string; slug?: string | null; positionOrder?: number | null } | null;
  /** Parsed `games.meta`; null for legacy or malformed values. */
  meta: GameMetaV1 | null;
  /** null = the bot side, or a friend who has not joined yet. */
  white: LivePlayerRecord | null;
  black: LivePlayerRecord | null;
  /** Snapshot names/ratings for a side without a member (bot: "Engine 1400"). */
  whiteName: string | null;
  blackName: string | null;
  whiteRating: number | null;
  blackRating: number | null;
  /** P9: rated games only (null for unrated games and for rated games of an unrated time class). */
  ratings?: LiveGameRatings | null;
}

interface Row {
  id: bigint;
  ref: string;
  status: GameStatus;
  mode: LiveGameMode | null;
  rated: boolean;
  timeClass: TimeClass | null;
  startingFen: string;
  startPly: number;
  studySeconds: number;
  initialTimeSeconds: number;
  incrementSeconds: number;
  moves: string;
  moveClocksMs: number[] | null;
  plyCount: number;
  fen: string | null;
  whiteTimeMs: number | null;
  blackTimeMs: number | null;
  clockRunning: string | null;
  phase: LivePhase | null;
  phaseEndsAt: Date | null;
  lastMoveAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  expiresAt: Date;
  endMethod: GameEndMethod | null;
  outcome: GameWinner | null;
  botElo: number | null;
  creatorId: bigint | null;
  opponentId: bigint | null;
  rematchOfId: bigint | null;
  rematchOfRef: string | null;
  chessPositionId: bigint | null;
  openingId: bigint | null;
  meta: unknown;
  whitePlayerId: bigint | null;
  whiteName: string | null;
  whiteRating: number | null;
  whiteTitle: string | null;
  whiteRef: string | null;
  whiteUserName: string | null;
  whiteAvatar: string | null;
  blackPlayerId: bigint | null;
  blackName: string | null;
  blackRating: number | null;
  blackTitle: string | null;
  blackRef: string | null;
  blackUserName: string | null;
  blackAvatar: string | null;
  tournamentId: bigint | null;
  tournamentRef: string | null;
  tournamentName: string | null;
  tournamentSlug: string | null;
  tournamentPositionOrder: number | null;
  poolRatings: unknown;
}

/** The session columns of a game row and its joins; callers add the WHERE. */
const LIVE_GAME_SELECT = Prisma.sql`
    SELECT g.id, g."referenceId" AS ref, g.status::text AS status, g.mode::text AS mode, g.rated,
           g."timeClass"::text AS "timeClass", g."startingFen", g."startPly", g."studySeconds",
           g."initialTimeSeconds", g."incrementSeconds", g.moves, g."moveClocksMs", g."plyCount", g.fen,
           g."whiteTimeMs", g."blackTimeMs", g."clockRunning", g.phase::text AS phase, g."phaseEndsAt",
           g."lastMoveAt", g."startedAt", g."completedAt", g."createdAt", g."expiresAt",
           g."endMethod"::text AS "endMethod", g.outcome::text AS outcome, g."botElo",
           g."creatorId", g."opponentId", g."rematchOfId", g."chessPositionId", g."openingId", g.meta,
           g."whitePlayerId", g."whiteName", g."whiteRating", g."whiteTitle",
           wu."referenceId" AS "whiteRef", wu.name AS "whiteUserName", wu."profilePictureUrl" AS "whiteAvatar",
           g."blackPlayerId", g."blackName", g."blackRating", g."blackTitle",
           bu."referenceId" AS "blackRef", bu.name AS "blackUserName", bu."profilePictureUrl" AS "blackAvatar",
           g."tournamentId", t."referenceId" AS "tournamentRef", t.name AS "tournamentName", t.slug AS "tournamentSlug",
           g."tournamentPositionOrder",
           pg."referenceId" AS "rematchOfRef", pr.ratings AS "poolRatings"
      FROM games g
      LEFT JOIN users wu ON wu.id = g."whitePlayerId"
      LEFT JOIN users bu ON bu.id = g."blackPlayerId"
      LEFT JOIN tournaments t ON t.id = g."tournamentId"
      LEFT JOIN games pg ON pg.id = g."rematchOfId"
      LEFT JOIN LATERAL (
        SELECT json_agg(json_build_object(
                 'userId', r."userId"::text, 'pool', r.pool::text, 'rating', r.rating, 'rd', r.rd,
                 'volatility', r.volatility, 'games', r.games, 'peak', r.peak, 'peakAt', r."peakAt",
                 'seededFrom', r."seededFrom", 'seedRating', r."seedRating", 'seedRd', r."seedRd",
                 'updatedAt', r."updatedAt")) AS ratings
          FROM player_ratings r
         WHERE g.rated
           AND r."userId" IN (g."whitePlayerId", g."blackPlayerId")
           AND r.pool = CASE g."timeClass" WHEN 'CLASSICAL' THEN 'RAPID'::"TimeClass" ELSE g."timeClass" END
      ) pr ON true`;

export function loadLiveGameSql(ref: string): Prisma.Sql {
  return Prisma.sql`${LIVE_GAME_SELECT}
     WHERE g."referenceId" = ${ref}`;
}

function player(
  userId: bigint | null,
  ref: string | null,
  snapshotName: string | null,
  userName: string | null,
  rating: number | null,
  title: string | null,
  avatarUrl: string | null,
): LivePlayerRecord | null {
  if (userId == null || ref == null) return null;
  return { userId, ref, name: snapshotName ?? userName ?? "", rating, title, avatarUrl };
}

/** Loads one game by ref for a socket session (or any server reader). `null` when there is no such game. */
export async function loadLiveGame(db: SqlClient, ref: string): Promise<LiveGameRecord | null> {
  const rows = await db.$queryRaw<Row[]>(loadLiveGameSql(ref));
  const r = rows[0];
  return r ? toRecord(r) : null;
}

/**
 * The socket's boot restore in ONE statement (plan 6.6.8, 7.6): every game that has a journal file (whatever its
 * status: the caller learns which ones already ended) plus every live human game that moved within the window
 * (`restoreList`'s rows), as session records. It replaces the restore list plus one load per candidate, which on the
 * dev box (Mumbai → Neon us-east-1) cost a new pooled connection per parallel load: 5.6–6.9 s for one live game.
 * Served by `games_referenceId_key` and the partial `games_open_idx`.
 */
export function restoreCandidatesSql(journalRefs: readonly string[], windowMs: number): Prisma.Sql {
  return Prisma.sql`${LIVE_GAME_SELECT}
     WHERE g."referenceId" = ANY(${[...journalRefs]}::text[])
        OR (g.status = 'IN_PROGRESS' AND g.mode IN ('FRIEND', 'ONLINE', 'TOURNAMENT')
            AND g."lastMoveAt" > now() - (${windowMs}::int * interval '1 millisecond'))`;
}

export async function loadRestoreCandidates(
  db: SqlClient,
  journalRefs: readonly string[],
  windowMs: number,
): Promise<LiveGameRecord[]> {
  const rows = await db.$queryRaw<Row[]>(restoreCandidatesSql(journalRefs, windowMs));
  return rows.map(toRecord);
}

/** The rated pool of a stored time class, or null (UNTIMED / DAILY / unknown games are never rated). */
export function ratedPoolOf(timeClass: TimeClass | null): LiveRatedPool | null {
  switch (timeClass) {
    case "BULLET":
    case "BLITZ":
    case "RAPID":
      return timeClass;
    case "CLASSICAL":
      return "RAPID";
    default:
      return null;
  }
}

/** json_build_object renders timestamp(3) without a zone; the column holds UTC (P6 interface-check 0.4). */
function utcDate(value: unknown): Date | null {
  if (typeof value !== "string" || value === "") return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function num(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

interface PoolRatingJson {
  userId?: unknown;
  rating?: unknown;
  rd?: unknown;
  volatility?: unknown;
  games?: unknown;
  peak?: unknown;
  peakAt?: unknown;
  seededFrom?: unknown;
  seedRating?: unknown;
  seedRd?: unknown;
  updatedAt?: unknown;
}

function poolRating(j: PoolRatingJson | undefined): LivePoolRating | null {
  if (!j) return null;
  const rating = num(j.rating);
  const rd = num(j.rd);
  const volatility = num(j.volatility);
  const games = num(j.games);
  const updatedAt = utcDate(j.updatedAt);
  if (rating == null || rd == null || volatility == null || games == null || updatedAt == null) return null;
  return {
    rating,
    rd,
    volatility,
    games,
    peak: num(j.peak),
    peakAt: utcDate(j.peakAt),
    seededFrom: typeof j.seededFrom === "string" ? j.seededFrom : null,
    seedRating: num(j.seedRating),
    seedRd: num(j.seedRd),
    updatedAt,
  };
}

function ratingsOf(r: Row): LiveGameRatings | null {
  const pool = r.rated ? ratedPoolOf(r.timeClass) : null;
  if (!pool) return null;
  const rows = Array.isArray(r.poolRatings) ? (r.poolRatings as PoolRatingJson[]) : [];
  const of = (userId: bigint | null) => (userId == null ? undefined : rows.find((x) => x.userId === userId.toString()));
  return { pool, w: poolRating(of(r.whitePlayerId)), b: poolRating(of(r.blackPlayerId)) };
}

function toRecord(r: Row): LiveGameRecord {
  return {
    id: r.id,
    ref: r.ref,
    status: r.status,
    mode: r.mode,
    rated: r.rated,
    timeClass: r.timeClass,
    startingFen: r.startingFen,
    startPly: r.startPly,
    studySeconds: r.studySeconds,
    initialTimeSeconds: r.initialTimeSeconds,
    incrementSeconds: r.incrementSeconds,
    moves: r.moves,
    moveClocksMs: r.moveClocksMs ?? [],
    plyCount: r.plyCount,
    fen: r.fen,
    whiteTimeMs: r.whiteTimeMs,
    blackTimeMs: r.blackTimeMs,
    clockRunning: r.clockRunning === "w" || r.clockRunning === "b" ? r.clockRunning : null,
    phase: r.phase,
    phaseEndsAt: r.phaseEndsAt,
    lastMoveAt: r.lastMoveAt,
    startedAt: r.startedAt,
    completedAt: r.completedAt,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    endMethod: r.endMethod,
    outcome: r.outcome,
    botElo: r.botElo,
    creatorId: r.creatorId,
    opponentId: r.opponentId,
    rematchOfId: r.rematchOfId,
    rematchOfRef: r.rematchOfRef ?? null,
    chessPositionId: r.chessPositionId,
    openingId: r.openingId,
    tournament:
      r.tournamentId != null && r.tournamentRef != null
        ? {
            id: r.tournamentId,
            ref: r.tournamentRef,
            name: r.tournamentName ?? "",
            slug: r.tournamentSlug ?? null,
            positionOrder: r.tournamentPositionOrder ?? null,
          }
        : null,
    meta: parseGameMeta(r.meta),
    white: player(r.whitePlayerId, r.whiteRef, r.whiteName, r.whiteUserName, r.whiteRating, r.whiteTitle, r.whiteAvatar),
    black: player(r.blackPlayerId, r.blackRef, r.blackName, r.blackUserName, r.blackRating, r.blackTitle, r.blackAvatar),
    whiteName: r.whiteName,
    blackName: r.blackName,
    whiteRating: r.whiteRating,
    blackRating: r.blackRating,
    ratings: ratingsOf(r),
  };
}
