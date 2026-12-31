// CHL-3 `POST /api/challenges/{code}/accept` (phase-09 plan §6.4, §7.5, §8.4, §8.5, §8.9 "Accept use case").
//
// One interactive transaction ({maxWait: 2000, timeout: 5000}, on Vercel next to Neon):
//   1. The conditional UPDATE … RETURNING on `challenges_code_key` (OPEN, unexpired by the database clock, not the
//      creator's own); it locks the row, so of two parallel accepts one wins and the other re-reads ACCEPTED.
//      0 rows → one re-read maps the reason: unknown → 404; own → 409 own_link; accepted by me → 200 with the stored
//      game (the replay after a dropped response); accepted by someone else → 409 already_started + gameRef;
//      cancelled / declined / expired → 410 gone.
//   2. The creator must still be able to play (P1's entitlement rule) → else roll back, 410 creator_unavailable.
//   2b. Both members' live-game advisory locks (`liveGameLockSql`, held to commit): a quick-match creation for either
//      of them that runs meanwhile inserts nothing, and step 3 (a new READ COMMITTED snapshot) sees any matched game
//      that committed before the locks were granted (FIX-3: a player is never in two live games).
//   3. One statement of checks: the accepter's live human game (`games_open_idx`) → 409 already_in_game + its ref;
//      the creator's game in progress (any human mode, rated or casual link) → 409 already_in_game without a ref
//      (fix-b, staging M7: plan §8.9 step 3 checked rated only, so a casual link accepted while the creator played a
//      rated game put the creator in two live games; FIX-3's rule is "a player is never in two live games"). The
//      creator's own WAITING legacy invites do not count (no game is being played); the pair's finished rated games in 24 h
//      (`game_players_h2h_idx`, aborted games excluded) → the 4th and later are casual (§8.5 rule 5); whether the
//      accepter's account is under an hour old (`challenge_accepted.signed_up_from_link`).
//   4. Both effective ratings in one statement (`getEffectiveRatings`: the stored row or the seed rule).
//   5. Colours: white/black as asked, random = `crypto.randomInt(2)` (§8.4).
//   6. P2's `createLiveGame` (one statement): FRIEND, both sides, IN_PROGRESS, phase WAITING, `rated`, `timeClass`,
//      the start FEN and ply, the practice position and its meta for a legend start, `meta.source = "challenge"`,
//      both game_players rows with `ratingBefore`.
//   7. `UPDATE challenges SET "gameId"` and commit.
// The route then emits `challenge:accepted` to the creator, purges `challenge:<code>` and sends `challenge_accepted`
// in `after()`.
import { randomInt } from "node:crypto";
import { Prisma } from "@repo/db";
import { createLiveGame } from "@repo/db/games";
import { emptyGameMeta, type GameMetaV1Input } from "@repo/db/json";
import { liveGameLockSql, type SqlClient } from "@repo/db/live";
import { PAIR_RATED_CAP } from "@repo/game-core/rating/rules";
import { ratingPoolOf, timeClassOf } from "@repo/game-core/rules/timeClass";
import { getEffectiveRatings } from "../ratings/getEffectiveRatings";
import { creatorSide, isCreatorColor, startToWire, type ChallengeStartWire, type ChallengeStatus } from "./challengeState";
import { ChallengeError, conflict, gone, notFound } from "./errors";
import { NOW_UTC, type ChallengeReadDeps, type CreatorBilling } from "./getChallengePublic";

/** Prisma's interactive transaction, as much of it as the use case needs. */
export interface TransactionRunner {
  $transaction<T>(fn: (tx: SqlClient) => Promise<T>, options?: { maxWait?: number; timeout?: number }): Promise<T>;
}

export const ACCEPT_TX_OPTIONS = { maxWait: 2_000, timeout: 5_000 } as const;
/** The legacy expiry column of the game row (it is IN_PROGRESS from the start; the socket owns its life). */
const GAME_EXPIRES_MS = 24 * 3_600_000;

export interface AcceptChallengeInput {
  code: string;
  me: { id: bigint; name: string };
  now: Date;
}

export interface AcceptChallengeDeps extends Pick<ChallengeReadDeps, "creatorPlays" | "legend"> {
  /** 0 or 1; default crypto.randomInt(2). */
  coin?: () => number;
}

export interface AcceptChallengeResult {
  gameRef: string;
  you: "w" | "b";
  rated: boolean;
  /** true: the accepter repeated an accept that had already succeeded (no new game). */
  replayed: boolean;
  creatorRef: string;
  startFrom: ChallengeStartWire;
  /** From the link's creation to this accept (telemetry). */
  msSinceCreated: number;
  /** The accepting account was created less than an hour ago (telemetry: the growth loop). */
  signedUpFromLink: boolean;
  pool: "BULLET" | "BLITZ" | "RAPID" | null;
}

interface AcceptedRow extends CreatorBilling {
  id: bigint;
  creatorId: bigint;
  startFen: string;
  startFrom: string;
  chessPositionId: bigint | null;
  initialSeconds: number;
  incrementSeconds: number;
  creatorColor: string;
  rated: boolean;
  createdAt: Date;
  dbNow: Date;
  creatorRef: string;
  creatorName: string | null;
  positionSlug: string | null;
}

export function acceptUpdateSql(code: string, me: bigint): Prisma.Sql {
  return Prisma.sql`
    UPDATE challenges c SET status = 'ACCEPTED', "acceptedById" = ${me}, "acceptedAt" = ${NOW_UTC}
      FROM users u
     WHERE c.code = ${code} AND c.status = 'OPEN' AND c."expiresAt" > ${NOW_UTC} AND c."creatorId" <> ${me}
       AND u.id = c."creatorId"
    RETURNING c.id, c."creatorId", c."startFen", c."startFrom"::text AS "startFrom", c."chessPositionId", c."initialSeconds",
              c."incrementSeconds", c."creatorColor", c.rated, c."createdAt", ${NOW_UTC} AS "dbNow",
              u."referenceId" AS "creatorRef", u.name AS "creatorName", u.role::text AS role, u."subscriptionStatus",
              u."currentPeriodEnd", u."cancelAtPeriodEnd",
              (SELECT p."referenceId" FROM chess_positions p WHERE p.id = c."chessPositionId") AS "positionSlug"`;
}

interface ReadBackRow {
  status: ChallengeStatus;
  expired: boolean;
  creatorId: bigint;
  acceptedById: bigint | null;
  startFrom: string;
  createdAt: Date;
  dbNow: Date;
  creatorRef: string;
  initialSeconds: number;
  incrementSeconds: number;
  gameRef: string | null;
  whitePlayerId: bigint | null;
  gameRated: boolean | null;
}

export function acceptReadBackSql(code: string): Prisma.Sql {
  return Prisma.sql`
    SELECT c.status::text AS status, (c."expiresAt" <= ${NOW_UTC}) AS expired, c."creatorId", c."acceptedById",
           c."startFrom"::text AS "startFrom", c."createdAt", ${NOW_UTC} AS "dbNow", u."referenceId" AS "creatorRef",
           c."initialSeconds", c."incrementSeconds",
           g."referenceId" AS "gameRef", g."whitePlayerId", g.rated AS "gameRated"
      FROM challenges c
      JOIN users u ON u.id = c."creatorId"
      LEFT JOIN games g ON g.id = c."gameId"
     WHERE c.code = ${code}`;
}

interface ChecksRow {
  pair: number;
  myLive: string | null;
  creatorLive: string | null;
  newAccount: boolean;
}

/**
 * fix-r3 (staging 2026-12-04: a friend card said RATED and the game came out casual): the pair's finished rated games
 * in the last 24 h, the same count the accept's checks use, so the accept card can say beforehand that the cap makes
 * this game casual (`count >= PAIR_RATED_CAP`).
 */
export function pairRatedCountSql(me: bigint, creator: bigint): Prisma.Sql {
  return Prisma.sql`SELECT count(*)::int AS n FROM game_players
     WHERE "userId" = ${creator} AND "opponentUserId" = ${me} AND rated
       AND result IN ('WIN', 'LOSS', 'DRAW') AND "endedAt" > ${NOW_UTC} - interval '24 hours'`;
}

/** The accepter's live game, the creator's game in progress, the pair cap count and the account age, in one statement. */
export function acceptChecksSql(me: bigint, creator: bigint): Prisma.Sql {
  // `playingOnly`: IN_PROGRESS only (the creator's own unexpired WAITING legacy invite is not a game being played).
  const live = (who: bigint, playingOnly: boolean) => Prisma.sql`
    SELECT g."referenceId" FROM games g
     WHERE g.status IN ('WAITING_FOR_OPPONENT', 'IN_PROGRESS')
       AND (g."whitePlayerId" = ${who} OR g."blackPlayerId" = ${who})
       AND g.mode IN ('ONLINE', 'FRIEND', 'TOURNAMENT')
       AND ${playingOnly ? Prisma.sql`g.status = 'IN_PROGRESS'` : Prisma.sql`(g.status = 'IN_PROGRESS' OR g."expiresAt" > ${NOW_UTC})`}
     ORDER BY g."createdAt" DESC LIMIT 1`;
  return Prisma.sql`
    SELECT (SELECT count(*)::int FROM game_players
             WHERE "userId" = ${creator} AND "opponentUserId" = ${me} AND rated
               AND result IN ('WIN', 'LOSS', 'DRAW') AND "endedAt" > ${NOW_UTC} - interval '24 hours') AS pair,
           (${live(me, false)}) AS "myLive",
           (${live(creator, true)}) AS "creatorLive",
           COALESCE((SELECT "createdAt" > ${NOW_UTC} - interval '1 hour' FROM users WHERE id = ${me}), false) AS "newAccount"`;
}

export function linkGameSql(challengeId: bigint, gameId: bigint): Prisma.Sql {
  return Prisma.sql`UPDATE challenges SET "gameId" = ${gameId} WHERE id = ${challengeId}`;
}

const poolOfRow = (r: { initialSeconds: number; incrementSeconds: number }) =>
  ratingPoolOf(timeClassOf({ initialSeconds: r.initialSeconds, incrementSeconds: r.incrementSeconds }));

/** Maps the re-read after an UPDATE that matched nothing (a replay returns the stored game). */
export function refusalOf(row: ReadBackRow | undefined, me: bigint): AcceptChallengeResult | ChallengeError {
  if (!row) return notFound();
  if (row.creatorId === me) return conflict("own_link");
  if (row.status === "ACCEPTED") {
    if (row.acceptedById === me && row.gameRef) {
      return {
        gameRef: row.gameRef,
        you: row.whitePlayerId === me ? "w" : "b",
        rated: !!row.gameRated,
        replayed: true,
        creatorRef: row.creatorRef,
        startFrom: startToWire(row.startFrom),
        msSinceCreated: Math.max(0, new Date(row.dbNow).getTime() - new Date(row.createdAt).getTime()),
        signedUpFromLink: false,
        pool: poolOfRow(row),
      };
    }
    return conflict("already_started", row.gameRef);
  }
  if (row.status === "CANCELLED") return gone("cancelled");
  if (row.status === "DECLINED") return gone("declined");
  if (row.status === "EXPIRED" || row.expired) return gone("expired");
  // OPEN, unexpired, someone else's, yet the UPDATE matched nothing: the creator row vanished mid-flight.
  return notFound();
}

export async function acceptChallenge(db: TransactionRunner, input: AcceptChallengeInput, deps: AcceptChallengeDeps): Promise<AcceptChallengeResult> {
  const me = input.me.id;
  return db.$transaction(async (tx) => {
    const updated = await tx.$queryRaw<AcceptedRow[]>(acceptUpdateSql(input.code, me));
    const row = updated[0];
    if (!row) {
      const back = await tx.$queryRaw<ReadBackRow[]>(acceptReadBackSql(input.code));
      const out = refusalOf(back[0], me);
      if (out instanceof ChallengeError) throw out;
      return out;
    }

    const dbNow = new Date(row.dbNow);
    if (!deps.creatorPlays(row, dbNow)) throw gone("creator_unavailable");

    await tx.$executeRaw(liveGameLockSql([me, row.creatorId]));
    const [checks] = await tx.$queryRaw<ChecksRow[]>(acceptChecksSql(me, row.creatorId));
    if (checks?.myLive) throw conflict("already_in_game", checks.myLive);
    if (checks?.creatorLive) throw conflict("already_in_game");
    const rated = row.rated && (checks?.pair ?? 0) < PAIR_RATED_CAP;

    const pool = poolOfRow(row);
    const ratings = await getEffectiveRatings(tx, [row.creatorId, me]);
    const ratingOf = (id: bigint) => {
      const eff = pool ? ratings.get(id)?.pools[pool] : undefined;
      return eff ? Math.round(eff.rating) : null;
    };

    const color = isCreatorColor(row.creatorColor) ? row.creatorColor : "random";
    const creatorIsWhite = creatorSide(color, (deps.coin ?? (() => randomInt(2)))()) === "w";
    const creator = { userId: row.creatorId, name: row.creatorName?.trim() || "Replay Chess player", rating: ratingOf(row.creatorId) };
    const accepter = { userId: me, name: input.me.name.trim() || "Replay Chess player", rating: ratingOf(me) };

    const startFrom = startToWire(row.startFrom);
    let meta: GameMetaV1Input = { ...emptyGameMeta(), source: "challenge" };
    if (startFrom === "legend" && row.positionSlug) {
      const legend = await deps.legend(row.positionSlug);
      if (legend) meta = { ...legend.meta, source: "challenge" };
    }
    // fix-r3: a rated link the pair cap made casual says so on both players' game screens (meta.pairCap).
    if (row.rated && !rated) meta = { ...meta, pairCap: true };

    const game = await createLiveGame(tx, {
      mode: "FRIEND",
      creatorId: row.creatorId,
      opponentId: me,
      white: creatorIsWhite ? creator : accepter,
      black: creatorIsWhite ? accepter : creator,
      startingFen: row.startFen,
      initialTimeSeconds: row.initialSeconds,
      incrementSeconds: row.incrementSeconds,
      status: "IN_PROGRESS",
      phase: "WAITING",
      rated,
      chessPositionId: row.chessPositionId,
      meta,
      expiresAt: new Date(input.now.getTime() + GAME_EXPIRES_MS),
      now: input.now,
    });
    await tx.$executeRaw(linkGameSql(row.id, game.id));

    return {
      gameRef: game.ref,
      you: creatorIsWhite ? "b" : "w",
      rated,
      replayed: false,
      creatorRef: row.creatorRef,
      startFrom,
      msSinceCreated: Math.max(0, dbNow.getTime() - new Date(row.createdAt).getTime()),
      signedUpFromLink: !!checks?.newAccount,
      pool,
    };
  }, ACCEPT_TX_OPTIONS);
}
