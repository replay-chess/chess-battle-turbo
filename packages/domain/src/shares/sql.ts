// The statements of the position-share use cases (phase-09 plan §6.4 `shares_owner_created_idx`, §7.1 SP-1…3, §8.10).
// One statement per step on `shares_code_key` (unique) or `shares_owner_created_idx (ownerId, createdAt DESC)`. Times
// are timestamp(3) without zone holding UTC: every comparison and write uses (now() AT TIME ZONE 'UTC') (P9 interface
// check §0.6), never the column default.
import { POSITION_SHARE_DAILY_CAP } from "@repo/contracts/http/play-paths";
import { Prisma } from "@repo/db";

const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
 * The per-owner lock that makes the durable daily cap hold under concurrent creates (P3's FIX-2 pattern,
 * `shareCapLockSql`): the first statement of SP-1's transaction, so the count in `createPositionShareSql` runs on a
 * snapshot taken after every earlier create of this owner committed. A separate key from P3's review-share lock.
 */
export function positionShareLockSql(ownerId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`position-share-cap:${ownerId}`}::text, 0))) l`;
}

export type PositionShareRowInput = {
  ownerId: bigint;
  code: string;
  fen: string;
  chessPositionId: bigint | null;
  gameId: bigint | null;
  ply: number | null;
  color: "w" | "b" | null;
  title: string | null;
  subtitle: string | null;
  note: string | null;
  themes: string[];
};

export type CreateOutcomeRow = {
  outcome: "created" | "capped";
  code: string | null;
  imageVersion: number | null;
  /** `capped` only: the oldest POSITION share of the owner inside the 24 h window, and the database's now. */
  oldestAt: Date | null;
  nowAt: Date | null;
};

/**
 * SP-1 in one statement (after the lock, in one transaction): the durable cap (`count(*)` of the owner's POSITION
 * shares created in the last 24 h, revoked ones included, so revoking never frees a slot) and the insert. One row
 * comes back (`created` or `capped`); none when the random code collided (the caller retries with another code).
 */
export function createPositionShareSql(a: PositionShareRowInput): Prisma.Sql {
  return Prisma.sql`
WITH cap AS (
  SELECT count(*)::int AS n, min("createdAt") AS oldest FROM shares
   WHERE "ownerId" = ${a.ownerId} AND kind = 'POSITION' AND "createdAt" > ${NOW} - interval '1 day'
), ins AS (
  INSERT INTO shares (code, kind, "ownerId", fen, "chessPositionId", "gameId", ply, color, title, subtitle, note, themes,
                      "showUsername", "imageVersion", "createdAt")
  SELECT ${a.code}, 'POSITION', ${a.ownerId}, ${a.fen}, ${a.chessPositionId}::bigint, ${a.gameId}::bigint,
         ${a.ply}::smallint, ${a.color}::char(1), ${a.title}::varchar(80), ${a.subtitle}::varchar(40),
         ${a.note}::varchar(140), ${a.themes}::text[], true, 1, ${NOW}
   WHERE (SELECT n FROM cap) < ${POSITION_SHARE_DAILY_CAP}
  ON CONFLICT (code) DO NOTHING
  RETURNING code, "imageVersion"::int AS "imageVersion"
)
SELECT 'created' AS outcome, code, "imageVersion", NULL::timestamp AS "oldestAt", NULL::timestamp AS "nowAt" FROM ins
UNION ALL
SELECT 'capped', NULL, NULL, cap.oldest, ${NOW} FROM cap WHERE cap.n >= ${POSITION_SHARE_DAILY_CAP}`;
}

export type SourceGameRow = {
  id: bigint;
  status: string;
  startingFen: string;
  startPly: number;
  moves: string;
  /** The viewer's colour in the game; null when the viewer did not play it. */
  color: "w" | "b" | null;
  mine: boolean;
};

/** The source game of a share from a game, with the viewer's `game_players` row (PK lookup) when there is one. */
export function sourceGameSql(viewerId: bigint, ref: string): Prisma.Sql {
  return Prisma.sql`
SELECT g.id, g.status::text AS status, g."startingFen", g."startPly"::int AS "startPly", g.moves,
       gp.color, (gp."userId" IS NOT NULL) AS mine
  FROM games g
  LEFT JOIN game_players gp ON gp."gameId" = g.id AND gp."userId" = ${viewerId}
 WHERE g."referenceId" = ${ref}`;
}

export type RevokeRow = {
  /** 1 when this call set `revokedAt`, 0 when it was already set or the viewer is not the owner. */
  revoked: number;
  /** null: no POSITION share has this code; false: someone else's. */
  mine: boolean | null;
};

/**
 * SP-3 in one statement: `revokedAt` once, only by the owner (the IDOR guard is in the UPDATE itself), and what the
 * share was before (unknown → 404, someone else's → 403, already revoked → 204 again).
 */
export function revokePositionShareSql(viewerId: bigint, code: string): Prisma.Sql {
  return Prisma.sql`
WITH upd AS (
  UPDATE shares SET "revokedAt" = ${NOW}
   WHERE code = ${code} AND kind = 'POSITION' AND "ownerId" = ${viewerId} AND "revokedAt" IS NULL
  RETURNING 1
)
SELECT (SELECT count(*)::int FROM upd) AS revoked, (s."ownerId" = ${viewerId}) AS mine
  FROM (SELECT 1) one
  LEFT JOIN shares s ON s.code = ${code} AND s.kind = 'POSITION'`;
}

/** A moderator's take-down: `known` false for no POSITION share with this code; `revoked` 0 when it was off already. */
export type TakeDownRow = { known: boolean; revoked: number };

/** `POST /api/admin/shares/{code}/take-down`: `revokedAt` once, whoever owns the share. The route's admin gate is the guard. */
export function takeDownPositionShareSql(code: string): Prisma.Sql {
  return Prisma.sql`
WITH upd AS (
  UPDATE shares SET "revokedAt" = ${NOW}
   WHERE code = ${code} AND kind = 'POSITION' AND "revokedAt" IS NULL
  RETURNING 1
)
SELECT EXISTS (SELECT 1 FROM shares WHERE code = ${code} AND kind = 'POSITION') AS known,
       (SELECT count(*)::int FROM upd) AS revoked`;
}

export type PublicShareRow = {
  code: string;
  fen: string | null;
  title: string | null;
  subtitle: string | null;
  themes: string[];
  note: string | null;
  showUsername: boolean;
  imageVersion: number;
  createdAt: Date;
  revoked: boolean;
  ownerRef: string | null;
  ownerName: string | null;
  positionSlug: string | null;
  /** The share came from one of the owner's games (its title names the owner: built at read time, sharePublicOf). */
  fromGame: boolean;
};

/**
 * SP-2, `/s/<code>` and OG-2: one statement by the unique code, kind POSITION only (a review share's code is unknown
 * here). Never selects `gameId`, `ply` or `color`: a share from a game reveals nothing about that game.
 */
export function publicPositionShareSql(code: string): Prisma.Sql {
  return Prisma.sql`
SELECT s.code, s.fen, s.title, s.subtitle, s.themes, s.note, s."showUsername", s."imageVersion"::int AS "imageVersion",
       s."createdAt", (s."revokedAt" IS NOT NULL) AS revoked,
       u."referenceId" AS "ownerRef", u.name AS "ownerName",
       CASE WHEN cp."isActive" THEN cp."referenceId" END AS "positionSlug", (s."gameId" IS NOT NULL) AS "fromGame"
  FROM shares s
  LEFT JOIN users u ON u.id = s."ownerId"
  LEFT JOIN chess_positions cp ON cp.id = s."chessPositionId"
 WHERE s.code = ${code} AND s.kind = 'POSITION'`;
}

/**
 * The owner's live human game (`games_open_idx`; the predicate of the hub's live-game check and of the accept checks):
 * while one exists, a FEN or practice share is refused like a share from the live game itself (plan §11.2 "live-game
 * help through shares"; verify-1 security F5: the raw `fen` source shared any board, including the live one).
 */
export function ownerLiveGameSql(ownerId: bigint): Prisma.Sql {
  return Prisma.sql`
SELECT g."referenceId" AS ref FROM games g
 WHERE g.status IN ('WAITING_FOR_OPPONENT', 'IN_PROGRESS')
   AND (g."whitePlayerId" = ${ownerId} OR g."blackPlayerId" = ${ownerId})
   AND g.mode IN ('ONLINE', 'FRIEND', 'TOURNAMENT')
   AND (g.status = 'IN_PROGRESS' OR g."expiresAt" > (now() AT TIME ZONE 'UTC'))
 ORDER BY g."createdAt" DESC LIMIT 1`;
}

export type SharedStartRow = {
  fen: string;
  chessPositionId: bigint | null;
  title: string | null;
  subtitle: string | null;
  fromGame: boolean;
  /** The owner's current name when the owner shows it (`showUsername`), else null. */
  sharerName: string | null;
};

/** `POST /api/games {start: {kind: "shared", code}}` and the challenge create: a live POSITION share's start. */
export function sharedStartSql(code: string): Prisma.Sql {
  return Prisma.sql`
SELECT s.fen, s."chessPositionId", s.title, s.subtitle, (s."gameId" IS NOT NULL) AS "fromGame",
       CASE WHEN s."showUsername" THEN u.name END AS "sharerName"
  FROM shares s LEFT JOIN users u ON u.id = s."ownerId"
 WHERE s.code = ${code} AND s.kind = 'POSITION' AND s."revokedAt" IS NULL AND s.fen IS NOT NULL`;
}
