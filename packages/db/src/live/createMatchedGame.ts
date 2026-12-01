// Quick-match game creation (phase-09 plan 7.4, 7.5, 8.2.5, 8.2.7, 9.2): ONE statement, so one round trip from the
// socket box (≈ 200 ms from Mumbai), following P2's createRematch pattern so `games` and both `game_players` rows appear
// atomically. It is the only statement a whole quick-match search costs (plan 9.1).
//
//   cap  rated, finished (not aborted) games of the pair in the last 24 h (plan 8.5 rule 5, game_players_h2h_idx);
//        the 4th and later games of a pair are casual
//   ng   INSERT INTO games … ON CONFLICT ("referenceId") DO NOTHING: the socket generates the ref, so a retry after a lost
//        response (or a transient Neon error, plan 7.5) inserts nothing and the caller reads the row back
//   gp   both game_players rows with "ratingBefore" = the rounded pool rating (P9 starts writing Glicko values)
//   lk   pg_try_advisory_xact_lock on both members' live-game keys (LIVE_GAME_LOCK_CLASS): the accept use case holds the
//        same keys (liveGameLockSql) from before its checks until it commits, so a friend game being created right
//        now makes this statement insert nothing (`refused: "locked"`) instead of a second live game
//   busy another IN_PROGRESS human game (ONLINE, FRIEND, TOURNAMENT) of either member, other than this ref: insert
//        nothing (`refused: "busy"` with the game) — "a player is never in two live games" (plan §11; FIX-3,
//        regression: verify-2 correctness #1, a friend game that is in the database but not yet in the socket's memory)
//
// Refusals throw MatchedGameRefused; a statement that inserted nothing because the ref already exists still reads the
// stored row back first (a retry of a creation that committed).
//
// The game is IN_PROGRESS in phase WAITING with meta.notBefore = startsAt (the machine leaves `waiting` only then) and
// "phaseEndsAt" = the join deadline (the `no_show` timer, plan 8.2.6). The legacy NOT NULL columns (creatorId,
// creatorTimeRemaining, opponentTimeRemaining, expiresAt) are still filled for legacy readers until C1. Timestamps are
// UTC (`now() AT TIME ZONE 'UTC'`, inputs cast `::timestamptz AT TIME ZONE 'UTC'`; P6 interface-check 0.4) and
// "updatedAt" is explicit (raw SQL bypasses Prisma's @updatedAt). The socket role replay_realtime already has INSERT on
// both tables and SELECT on game_players (sql/roles.sql).
import { Prisma } from "#generated";
import { newGameRef } from "../games/ref";
import { buildGameMeta, emptyGameMeta, type GameMetaV1Input } from "../json/game-meta";
import { clampRating, clipName, startPlyOf, studySecondsFor, timeClassOf } from "../games/derive";
import type { SqlClient, TimeClass } from "./types";

/** Rated games a pair may finish in 24 h; the next one is casual (plan 8.5, inv-play-a Q14, D9). */
export const PAIR_RATED_CAP_PER_DAY = 3;

/**
 * The class id (first key) of the per-member live-game advisory locks ("RC09"); the second key is the user id modulo
 * 2^31 - 1 (the int4 key space of the two-key form never overlaps the one-key bigint form other locks use).
 */
export const LIVE_GAME_LOCK_CLASS = 0x52433039;

const lockKey = (userId: bigint) => Prisma.sql`(${userId}::bigint % 2147483647)::int`;

/**
 * Blocking locks on the members' live-game keys for the rest of the caller's transaction (the accept use case runs it
 * before its live-game checks, in READ COMMITTED, so those checks see any matched game that committed meanwhile and a
 * concurrent createMatchedGame for either member refuses). Keys are taken in ascending id order (no deadlock between
 * two accepts). Run it with `$executeRaw` (the lock functions return void).
 */
export function liveGameLockSql(userIds: readonly bigint[]): Prisma.Sql {
  const ids = [...new Set(userIds.map(String))].map((x) => BigInt(x)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (ids.length === 0) throw new Error("liveGameLockSql: no user");
  // Target-list expressions are evaluated left to right: the keys are taken in this order. Run it with $executeRaw.
  return Prisma.sql`SELECT ${Prisma.join(ids.map((id) => Prisma.sql`pg_advisory_xact_lock(${LIVE_GAME_LOCK_CLASS}::int, ${lockKey(id)})`))}`;
}

/** A member of the pair already plays a live game. */
export interface BusyMember {
  userId: bigint;
  gameRef: string;
}

/** The statement inserted nothing on purpose: a member is busy (another live game) or a friend game is being created. */
export class MatchedGameRefused extends Error {
  constructor(
    readonly reason: "busy" | "locked",
    readonly busy: readonly BusyMember[],
  ) {
    super(`createMatchedGame refused: ${reason}`);
    this.name = "MatchedGameRefused";
  }
}

export function isMatchedGameRefused(error: unknown): error is MatchedGameRefused {
  return error instanceof MatchedGameRefused;
}

export interface MatchedSide {
  userId: bigint;
  /** Display name snapshot (≤ 40 chars). */
  name: string;
  /** The rounded pool rating the pair was matched on: display columns and "ratingBefore". */
  rating: number;
}

export interface CreateMatchedGameInput {
  /** Socket-generated game ref (cuid shape): the idempotency key. Default: a fresh `newGameRef()`. */
  ref?: string;
  white: MatchedSide;
  black: MatchedSide;
  /** The preset of the entry that joined first (plan 8.2.2). */
  initialSeconds: number;
  incrementSeconds: number;
  /** INITIAL_FEN for the standard start, else the position of the day (LEGEND_POOL). */
  startingFen: string;
  /** The practice position (legend start), else null. */
  chessPositionId?: bigint | null;
  /** Rules 1–4 of plan 8.5 (online, two members, a balanced start, a rated pool). The pair cap (rule 5) is applied here. */
  ratedEligible: boolean;
  /** GameMetaV1 input without the P9 keys: header, prefix and position card of the legend start (empty for the standard). */
  meta?: Omit<GameMetaV1Input, "source" | "notBefore"> | null;
  /** When the game may start (now + MATCH_COUNTDOWN_MS): meta.notBefore. */
  startsAt: Date;
  /** startsAt + ONLINE_JOIN_WINDOW_MS: "phaseEndsAt" (the no_show timer). */
  joinDeadline: Date;
  /** Legacy expiry. Default: 24 h from now (plan 8.2.7). */
  expiresInMs?: number;
}

export interface CreateMatchedGameResult {
  id: bigint;
  ref: string;
  /** Rules 1–5: false when the pair already finished 3 rated games in the last 24 h (or not eligible at all). */
  rated: boolean;
  /** false: the ref already existed (a retry); this is the stored game. */
  created: boolean;
  /** game_players rows this call wrote (2 when created, 0 on a replay). */
  players: number;
}

/** Resolves the derived column values. Exported for tests and for callers that log what they write. */
export function resolveMatchedGame(input: CreateMatchedGameInput) {
  if (input.white.userId === input.black.userId) throw new Error("createMatchedGame: a member cannot play both sides");
  if (input.joinDeadline.getTime() < input.startsAt.getTime()) {
    throw new Error("createMatchedGame: the join deadline is before the start");
  }
  const timeClass: TimeClass = timeClassOf({ initialSeconds: input.initialSeconds, incrementSeconds: input.incrementSeconds });
  const base = input.meta ? buildGameMeta(input.meta) : emptyGameMeta();
  const meta = buildGameMeta({ ...base, source: "queue", notBefore: input.startsAt.getTime() });
  const side = (s: MatchedSide) => {
    const rating = clampRating(s.rating);
    if (rating == null) throw new Error("createMatchedGame: a side's rating is not a number");
    return { userId: s.userId, name: clipName(s.name) ?? "", rating };
  };
  return {
    ref: input.ref ?? newGameRef(),
    timeClass,
    startPly: startPlyOf(input.startingFen),
    studySeconds: studySecondsFor(input.startingFen),
    initialMs: input.initialSeconds * 1000,
    meta,
    white: side(input.white),
    black: side(input.black),
    expiresMs: input.expiresInMs ?? 24 * 60 * 60 * 1000,
  };
}

/** Builds the statement (plan 8.2.7). Exported for EXPLAIN and the tests. */
export function createMatchedGameSql(input: CreateMatchedGameInput): { sql: Prisma.Sql; ref: string } {
  const r = resolveMatchedGame(input);
  const now = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
  const w = r.white.userId;
  const b = r.black.userId;
  const sql = Prisma.sql`
    WITH lk AS (
      SELECT pg_try_advisory_xact_lock(${LIVE_GAME_LOCK_CLASS}::int, ${lockKey(w)})
         AND pg_try_advisory_xact_lock(${LIVE_GAME_LOCK_CLASS}::int, ${lockKey(b)}) AS ok
    ), busy AS (
      SELECT g."referenceId" AS ref, g."whitePlayerId" AS wid, g."blackPlayerId" AS bid FROM games g
       WHERE g.status = 'IN_PROGRESS' AND g.mode IN ('ONLINE', 'FRIEND', 'TOURNAMENT')
         AND (g."whitePlayerId" IN (${w}::bigint, ${b}::bigint) OR g."blackPlayerId" IN (${w}::bigint, ${b}::bigint))
         AND g."referenceId" <> ${r.ref}
       ORDER BY g."createdAt" DESC LIMIT 4
    ), cap AS (
      SELECT count(*)::int AS n FROM game_players
       WHERE "userId" = ${r.white.userId}::bigint AND "opponentUserId" = ${r.black.userId}::bigint AND rated
         AND result IN ('WIN', 'LOSS', 'DRAW')
         AND "endedAt" > ${now} - interval '24 hours'
    ), ng AS (
      INSERT INTO games ("referenceId", mode, rated, "timeClass", "whitePlayerId", "blackPlayerId", "creatorId", "opponentId",
                         "startingFen", fen, "startPly", "studySeconds", "chessPositionId",
                         "initialTimeSeconds", "incrementSeconds", "creatorTimeRemaining", "opponentTimeRemaining",
                         "whiteTimeMs", "blackTimeMs", status, phase, "phaseEndsAt",
                         "whiteName", "blackName", "whiteRating", "blackRating", meta, source,
                         "startedAt", "lastMoveAt", "expiresAt", "createdAt", "updatedAt")
      SELECT ${r.ref}, 'ONLINE'::"GameMode",
             ${input.ratedEligible}::boolean AND (SELECT n FROM cap) < ${PAIR_RATED_CAP_PER_DAY}::int,
             ${r.timeClass}::"TimeClass", ${r.white.userId}::bigint, ${r.black.userId}::bigint,
             ${r.white.userId}::bigint, ${r.black.userId}::bigint,
             ${input.startingFen}, ${input.startingFen}, ${r.startPly}::smallint, ${r.studySeconds}::smallint,
             ${input.chessPositionId ?? null}::bigint,
             ${input.initialSeconds}::int, ${input.incrementSeconds}::int, ${input.initialSeconds}::int, ${input.initialSeconds}::int,
             ${r.initialMs}::int, ${r.initialMs}::int, 'IN_PROGRESS'::"GameStatus", 'WAITING'::"LivePhase",
             (${input.joinDeadline}::timestamptz AT TIME ZONE 'UTC'),
             ${r.white.name}::varchar(40), ${r.black.name}::varchar(40), ${r.white.rating}::smallint, ${r.black.rating}::smallint,
             ${JSON.stringify(r.meta)}::jsonb, 'REPLAY'::"GameSource",
             ${now}, ${now}, ${now} + (${r.expiresMs}::int * interval '1 millisecond'), ${now}, ${now}
       WHERE (SELECT ok FROM lk) AND NOT EXISTS (SELECT 1 FROM busy)
      ON CONFLICT ("referenceId") DO NOTHING
      RETURNING id, "referenceId", rated, "whitePlayerId", "blackPlayerId"
    ), gp AS (
      INSERT INTO game_players ("gameId", "userId", color, mode, "timeClass", rated, "opponentUserId", "opponentName",
                                "opponentRating", "ratingBefore", source, "createdAt", "updatedAt")
      SELECT ng.id, x.uid, x.color, 'ONLINE'::"GameMode", ${r.timeClass}::"TimeClass", ng.rated, x.opp, x.opp_name,
             x.opp_rating, x.my_rating, 'REPLAY'::"GameSource", ${now}, ${now}
        FROM ng CROSS JOIN LATERAL (VALUES
               (ng."whitePlayerId", 'w', ng."blackPlayerId", ${r.black.name}::varchar(40), ${r.black.rating}::smallint,
                ${r.white.rating}::smallint),
               (ng."blackPlayerId", 'b', ng."whitePlayerId", ${r.white.name}::varchar(40), ${r.white.rating}::smallint,
                ${r.black.rating}::smallint))
             AS x(uid, color, opp, opp_name, opp_rating, my_rating)
      RETURNING "gameId"
    )
    SELECT ng.id, ng."referenceId" AS ref, ng.rated, (SELECT count(*) FROM gp)::int AS players,
           (SELECT ok FROM lk) AS "lockOk",
           (SELECT COALESCE(json_agg(json_build_object('ref', ref, 'w', wid::text, 'b', bid::text)), '[]'::json) FROM busy) AS busy
      FROM (SELECT 1) AS one LEFT JOIN ng ON true`;
  return { sql, ref: r.ref };
}

/**
 * Creates the matched game in one statement. Returns `created: false` with the stored row when the ref already exists
 * (the retry after a lost response: one more primary-key read, only then). Pass the caller's `tx` inside a transaction.
 */
export async function createMatchedGame(db: SqlClient, input: CreateMatchedGameInput): Promise<CreateMatchedGameResult> {
  const { sql, ref } = createMatchedGameSql(input);
  const rows = await db.$queryRaw<
    {
      id: bigint | null;
      ref: string | null;
      rated: boolean | null;
      players: number;
      lockOk: boolean | null;
      busy: { ref: string; w: string; b: string }[] | null;
    }[]
  >(sql);
  const row = rows[0];
  if (row && row.id !== null && row.ref !== null) {
    return { id: row.id, ref: row.ref, rated: !!row.rated, created: true, players: row.players };
  }
  const existing = await db.$queryRaw<{ id: bigint; ref: string; rated: boolean; mode: string | null }[]>(Prisma.sql`
    SELECT id, "referenceId" AS ref, rated, mode::text AS mode FROM games WHERE "referenceId" = ${ref}`);
  const stored = existing[0];
  if (!stored) {
    if (row && row.lockOk === false) throw new MatchedGameRefused("locked", []);
    const ids = [input.white.userId, input.black.userId];
    const busy: BusyMember[] = [];
    for (const g of row?.busy ?? []) {
      for (const id of ids) {
        if ((g.w === String(id) || g.b === String(id)) && !busy.some((x) => x.userId === id)) busy.push({ userId: id, gameRef: g.ref });
      }
    }
    if (busy.length > 0) throw new MatchedGameRefused("busy", busy);
    throw new Error("createMatchedGame: the insert returned no row and the ref does not exist");
  }
  if (stored.mode !== "ONLINE") throw new Error(`createMatchedGame: ref ${ref} belongs to a ${stored.mode ?? "legacy"} game`);
  return { id: stored.id, ref: stored.ref, rated: stored.rated, created: false, players: 0 };
}
