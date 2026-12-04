// CHL-1 `POST /api/challenges` (phase-09 plan §6.4, §7.1, §7.5, §8.5, §8.9 "Create use case").
//
// 1. Resolve the start: the standard position; a practice position by slug (the P8 adapter: FEN, row id, LEGEND_POOL
//    balance); or a position share by code, read here directly (`shares`, kind POSITION; revoked or expired → 404).
//    A FEN chess.js refuses → 422 `illegal_position`.
// 2. `rated = body.rated && ratedEligible(FRIEND, start, pool)` (§8.5 rules 1, 3, 4; the pair cap is applied at accept).
// 3. ONE statement (`challenges_creatorId_status_idx`): count the creator's links of the last 24 h (the durable daily
//    cap, AP-11: counted from the rows, so emptying rate_limit_buckets cannot reset it), list their open links, cancel
//    the oldest beyond CHALLENGE_OPEN_MAX − 1 (the new link is the 5th), and insert the new link with
//    `expiresAt = now + 24 h` (the database clock, UTC) — all only when under the cap.
// 4. A unique violation on the random code retries with a fresh code (CHALLENGE_CODE_INSERT_ATTEMPTS in all).
// 5. The answer is the public projection (one more statement) and the absolute `/join/<code>` URL.
import { Chess } from "chess.js";
import { CHALLENGE_DAILY_CAP, CHALLENGE_OPEN_MAX, CHALLENGE_TTL_HOURS, challengeJoinPath } from "@repo/contracts/http/play-paths";
import type { ChallengeCreateBody, ChallengeCreateData } from "@repo/contracts/http/challenges";
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { CHALLENGE_CODE_INSERT_ATTEMPTS, newChallengeCode, type RandomBytes } from "@repo/game-core/codes/challenge";
import { INITIAL_FEN } from "@repo/game-core/constants";
import { ratedEligible, type RatedStart } from "@repo/game-core/rating/rules";
import { presetSeconds, timeClassOf } from "@repo/game-core/rules/timeClass";
import { CHALLENGE_STARTS, type ChallengeStartDb } from "./challengeState";
import { ChallengeError, conflict, notFound } from "./errors";
import { NOW_UTC, getChallengePublic, type ChallengeReadDeps, type ChallengeRecord } from "./getChallengePublic";

export interface CreateChallengeDeps extends ChallengeReadDeps {
  /** `appOrigin()` of the web (dev links open on dev). */
  origin: string;
  /**
   * Statements run in order inside ONE transaction, each returning its rows (Prisma's batch `$transaction`): the
   * per-creator lock, then the insert, so the daily cap and the open-links max hold under concurrent creates.
   */
  transaction: (statements: readonly Prisma.Sql[]) => Promise<unknown[][]>;
  /** Code randomness (tests force collisions). Default: crypto.getRandomValues. */
  random?: RandomBytes;
}

export interface CreateChallengeResult {
  data: ChallengeCreateData;
  record: ChallengeRecord;
  /** Open links this create cancelled (0 or 1). */
  cancelled: number;
}

/** A resolved start (what the row stores). */
export interface ResolvedStart {
  startFrom: ChallengeStartDb;
  fen: string;
  chessPositionId: bigint | null;
  shareId: bigint | null;
  rated: RatedStart;
}

/** chess.js accepts it as a position (a legal FEN); illegal → 422. */
export function assertLegalFen(fen: string): void {
  try {
    new Chess(fen);
  } catch {
    throw new ChallengeError("illegal_position");
  }
}

export function sharedStartSql(code: string): Prisma.Sql {
  return Prisma.sql`
    SELECT s.id, s.fen FROM shares s
     WHERE s.code = ${code} AND s.kind = 'POSITION' AND s."revokedAt" IS NULL AND s.fen IS NOT NULL
       AND (s."expiresAt" IS NULL OR s."expiresAt" > ${NOW_UTC})`;
}

export async function resolveStart(db: SqlClient, body: ChallengeCreateBody, deps: Pick<ChallengeReadDeps, "legend">): Promise<ResolvedStart> {
  if (body.startFrom === "legend") {
    const legend = await deps.legend(body.positionSlug!);
    if (!legend) throw notFound("position");
    assertLegalFen(legend.fen);
    return {
      startFrom: CHALLENGE_STARTS.legend,
      fen: legend.fen,
      chessPositionId: legend.positionId,
      shareId: null,
      rated: { kind: "legend", balanceCp: legend.balanceCp },
    };
  }
  if (body.startFrom === "shared") {
    const rows = await db.$queryRaw<{ id: bigint; fen: string }[]>(sharedStartSql(body.sharedCode!));
    const share = rows[0];
    if (!share) throw notFound("share");
    assertLegalFen(share.fen);
    return { startFrom: CHALLENGE_STARTS.shared, fen: share.fen, chessPositionId: null, shareId: share.id, rated: { kind: "shared" } };
  }
  return { startFrom: CHALLENGE_STARTS.start, fen: INITIAL_FEN, chessPositionId: null, shareId: null, rated: { kind: "standard" } };
}

export interface InsertChallengeInput {
  code: string;
  creatorId: bigint;
  start: ResolvedStart;
  initialSeconds: number;
  incrementSeconds: number;
  creatorColor: "white" | "black" | "random";
  rated: boolean;
}

/**
 * The per-creator lock that makes the daily cap (50 / 24 h) and the open-links max (5) hold under concurrent creates
 * (SP-1's `positionShareLockSql` pattern): the first statement of the create transaction, so the count in
 * insertChallengeSql runs on a snapshot taken after every earlier create of this creator committed (READ COMMITTED: each
 * statement takes its own snapshot). regression: challenge-cap-race (verify-1 correctness #3: 10 parallel creates at 47
 * made 57 links and 10 open).
 */
export function challengeCapLockSql(creatorId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`challenge-cap:${creatorId}`}::text, 0))) l`;
}

/** The cap, auto-cancel and insert as one statement (§6.4 `challenges_creatorId_status_idx`). */
export function insertChallengeSql(input: InsertChallengeInput): Prisma.Sql {
  return Prisma.sql`
    WITH s AS (
      SELECT count(*) FILTER (WHERE "createdAt" > ${NOW_UTC} - interval '24 hours')::int AS day,
             min("createdAt") FILTER (WHERE "createdAt" > ${NOW_UTC} - interval '24 hours') AS oldest,
             COALESCE(array_agg(id ORDER BY "createdAt" DESC, id DESC)
                        FILTER (WHERE status = 'OPEN' AND "expiresAt" > ${NOW_UTC}), '{}'::bigint[]) AS open
        FROM challenges WHERE "creatorId" = ${input.creatorId}
    ), ok AS (
      SELECT (SELECT day FROM s) < ${CHALLENGE_DAILY_CAP}::int AS allowed
    ), cancelled AS (
      UPDATE challenges SET status = 'CANCELLED'
       WHERE id = ANY((SELECT open FROM s)[${CHALLENGE_OPEN_MAX}::int:]) AND status = 'OPEN' AND (SELECT allowed FROM ok)
      RETURNING id
    ), ins AS (
      INSERT INTO challenges (code, "creatorId", "startFrom", "chessPositionId", "shareId", "startFen", "initialSeconds",
                              "incrementSeconds", "creatorColor", rated, status, "expiresAt", "createdAt")
      SELECT ${input.code}, ${input.creatorId}, ${input.start.startFrom}::"ChallengeStart", ${input.start.chessPositionId}::bigint,
             ${input.start.shareId}::bigint, ${input.start.fen}, ${input.initialSeconds}::int, ${input.incrementSeconds}::int,
             ${input.creatorColor}, ${input.rated}::boolean, 'OPEN'::"ChallengeStatus",
             ${NOW_UTC} + (${CHALLENGE_TTL_HOURS}::int * interval '1 hour'), ${NOW_UTC}
       WHERE (SELECT allowed FROM ok)
      RETURNING code
    )
    SELECT (SELECT day FROM s) AS day, (SELECT oldest FROM s) AS oldest, ${NOW_UTC} AS "dbNow",
           (SELECT count(*)::int FROM cancelled) AS cancelled, (SELECT code FROM ins) AS code`;
}

type InsertRow = { day: number; oldest: Date | null; dbNow: Date; cancelled: number; code: string | null };

/** A Postgres unique violation (23505) as Prisma reports it for raw statements (P2010) or mapped (P2002). */
export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  if (e.code === "P2002" || e.code === "23505" || e.meta?.code === "23505") return true;
  return typeof e.message === "string" && e.message.includes("23505");
}

/** 429 `rate_limited`, window `day`, Retry-After = when the oldest link of the last 24 h leaves the window. */
export function dailyCapError(row: Pick<InsertRow, "oldest" | "dbNow">): ChallengeError {
  const leaves = row.oldest ? new Date(row.oldest).getTime() + 24 * 3_600_000 : new Date(row.dbNow).getTime() + 60_000;
  const retryAfterSec = Math.max(1, Math.ceil((leaves - new Date(row.dbNow).getTime()) / 1000));
  return new ChallengeError("rate_limited", { retryAfterSec, details: { window: "day", reason: "challenge_daily_limit" } });
}

/**
 * The creator's human game in progress (`games_open_idx`; ONLINE / FRIEND / TOURNAMENT, IN_PROGRESS), newest first.
 * fix-r2 (staging 2026-12-04 F1): accepting a link is refused while the CREATOR plays (acceptChallenge step 3), so a
 * link made during a live game could never be accepted; the create is refused the same way (409 already_in_game +
 * the game to return to), as `queue:join` and accept refuse. A WAITING legacy invite and bot / legend-bot games never
 * count (the same rule as acceptChecksSql's `creatorLive`).
 */
export function creatorPlayingSql(creatorId: bigint): Prisma.Sql {
  return Prisma.sql`
    SELECT g."referenceId" AS ref FROM games g
     WHERE g.status IN ('WAITING_FOR_OPPONENT', 'IN_PROGRESS') AND g.status = 'IN_PROGRESS'
       AND (g."whitePlayerId" = ${creatorId} OR g."blackPlayerId" = ${creatorId})
       AND g.mode IN ('ONLINE', 'FRIEND', 'TOURNAMENT')
     ORDER BY g."createdAt" DESC LIMIT 1`;
}

export async function createChallenge(
  db: SqlClient,
  input: { creatorId: bigint; body: ChallengeCreateBody },
  deps: CreateChallengeDeps,
): Promise<CreateChallengeResult> {
  const { body } = input;
  const playing = await db.$queryRaw<{ ref: string }[]>(creatorPlayingSql(input.creatorId));
  if (playing[0]) throw conflict("already_in_game", playing[0].ref);
  const start = await resolveStart(db, body, deps);
  const { initialSeconds, incrementSeconds } = presetSeconds(body.tc);
  const rated =
    body.rated === true &&
    ratedEligible({ mode: "FRIEND", challengeRated: true, start: start.rated, timeClass: timeClassOf({ initialSeconds, incrementSeconds }) });

  let inserted: InsertRow | null = null;
  for (let attempt = 1; attempt <= CHALLENGE_CODE_INSERT_ATTEMPTS && !inserted; attempt++) {
    const code = newChallengeCode(deps.random);
    try {
      const [, rows] = await deps.transaction([
        challengeCapLockSql(input.creatorId),
        insertChallengeSql({ code, creatorId: input.creatorId, start, initialSeconds, incrementSeconds, creatorColor: body.color, rated }),
      ]);
      inserted = (rows as InsertRow[] | undefined)?.[0] ?? null;
      if (!inserted) throw new Error("createChallenge: the insert returned no row");
    } catch (err) {
      if (!isUniqueViolation(err) || attempt === CHALLENGE_CODE_INSERT_ATTEMPTS) throw err;
    }
  }
  if (!inserted!.code) throw dailyCapError(inserted!);
  const code = inserted!.code;
  const record = await getChallengePublic(db, code, deps);
  if (!record) throw new Error("createChallenge: the new link is not readable");
  return {
    data: { code, url: `${deps.origin}${challengeJoinPath(code)}`, expiresAt: record.dto.expiresAt, challenge: record.dto },
    record,
    cancelled: inserted!.cancelled,
  };
}
