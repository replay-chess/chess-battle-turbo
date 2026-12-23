// Phase 10 persona writer (phase-10 plan 6.10; testing X4; build plan WP0-SCHEMA; the owner's "real data, not mocks"
// rule): puts one P10 state (./p10-persona-states.ts) on a pool user or S. Called by apps/web/scripts/dev/personas.ts
// after its guards (the Neon dev endpoint or a local Postgres; pool users and S only) and after P1's billing UPDATE,
// P3's game clear and the P4-P9 states, and by the integration test on a local Postgres. Carries its own guards too:
// a shared e2e letter (A–R) is refused, pool users 17-24 (the staging seed) are refused as target and as partner, and
// the user-count tripwire runs before any write.
//
// A reset:
//   1. `clearP10State`: every P10 row of the member (username history, milestones, blocks either way, push
//      subscriptions, notifications, export jobs, the member's queued P10 job rows, reports about the member) and the
//      M10 users columns back to their defaults (one transaction, the users row locked first);
//   2. the persona's users columns (username / usernameKey, time zone, the pause window, the scheduled switch, the
//      failed renewal) and default preferences (prefs '{}' with the version bumped; consent is kept);
//   3. the games: real CC0 Lichess games (P6's extract, P6's builder: P3's seed builders and writer) against the
//      synthetic opponent or the slot partner, P3's two legend practice games, and Chess.com fixture games mapped by
//      @repo/chess-import's real mapper on a linked account; then ANALYZE_GAME for the newest `analyse` online games
//      (`enqueueAnalysisSql`, as a finished game enqueues it), a signed kick and a wait until the RUNNING worker has
//      graded them (the worker writes the analyses and extracts both members' mistakes);
//   4. the milestone rows the §8.9 evaluator awards on these rows, and the deletion fixture's reports.
// Idempotent: a second run leaves the same rows (the games are rewritten by deterministic refs and re-graded).
import { Prisma, type PrismaClient } from "#generated";
import type { ImportedGame } from "@repo/chess-import/types";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { updateBothAfterGame, type RatingState } from "@repo/game-core/rating";
import { MAX_TARGET_USERS } from "../prisma/seed-guards";
import { enqueueAnalysisSql } from "../src/jobs";
import { seededRef, type SeedFixture, type SeedMember } from "./builders";
import { CHESSCOM_FIXTURE_USER, fixtureGames, personaExternalId, personaLinkExternalId } from "./p04-personas";
import { P06_OPPONENT, personaFixture, type P06Kick } from "./p06-personas";
import { personaSourceGames, type P06Cell, type P06SourceGame, type PlannedGame } from "./p06-persona-states";
import {
  getP10PersonaState,
  isForbiddenPoolSlot,
  p10Username,
  P10_PAUSE,
  P10_PAYMENT_FAILURE,
  P10_SWITCH,
  type P10GamePick,
  type P10PersonaName,
  type P10PersonaState,
  type P10Result,
} from "./p10-persona-states";
import { KT_FEN, legendFixtureGame, legendKtFixture, OPERA_FEN } from "./review";
import { checkTripwire, SeedGuardError } from "./target";
import { clearMemberGames, ensureSeedUser, SHARED_LETTER_EMAIL, ts, writeFixtures } from "./writer";

export interface P10WriteOptions {
  now?: Date;
  /** The pool slot of `email` (`S` for the persona user): the username suffix and the forbidden-slot guard. */
  slot: number | "S";
  /** The slot partner's email (p10-rival, p10-delete). */
  partnerEmail?: string;
  /** The partner's pool slot (refused when it is one of 17-24). */
  partnerSlot?: number;
  /** Wakes the running analysis worker (a signed kick); required by the personas with graded games. */
  kick?: P06Kick;
  log?: (line: string) => void;
  /** The longest the reset waits for the worker (default 6 minutes). */
  timeoutMs?: number;
  /** Poll interval (default 750 ms). */
  pollMs?: number;
}

export interface P10ClearReport {
  usernameHistory: number;
  milestones: number;
  blocks: number;
  pushSubscriptions: number;
  notifications: number;
  exports: number;
  jobs: number;
  reportsAbout: number;
}

export interface P10PersonaReport {
  persona: P10PersonaName;
  userId: bigint;
  userRef: string;
  username: string | null;
  cleared: P10ClearReport;
  /** Game refs written by this reset, online games newest first, then the legend and the imported games. */
  gameRefs: string[];
  /** Games graded by the worker in this reset. */
  analysed: number;
  imported: number;
  milestones: number;
  reports: number;
}

/** The P10 job kinds that carry the member (`jobs."userId"`); the global kinds (drains, sweeps) are never per member. */
export const P10_MEMBER_JOB_KINDS = ["MILESTONES_EVALUATE", "EXPORT_BUILD", "MEMBERSHIP_PAUSE_EDGE", "BILLING_CUSTOMER_SYNC"] as const;

const TX_TIMEOUT_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 6 * 60_000;
const KICK_EVERY_MS = 10_000;
const DAY_MS = 86_400_000;

interface TargetUser {
  id: bigint;
  ref: string;
  name: string;
}

type Tx = Prisma.TransactionClient;

function refuseShared(email: string): void {
  if (SHARED_LETTER_EMAIL.test(email)) {
    throw new SeedGuardError(`refusing: ${email} is a shared e2e user; personas run on pool users or S`);
  }
}

async function targetUser(db: PrismaClient | Tx, email: string): Promise<TargetUser> {
  const rows = await db.$queryRaw<TargetUser[]>(Prisma.sql`SELECT id, "referenceId" AS ref, name FROM users WHERE email = ${email}`);
  if (!rows[0]) throw new SeedGuardError(`no users row for ${email}; provision it first`);
  return rows[0];
}

// ── Clear ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Removes every P10 row of the member and puts the M10 users columns back to their defaults (every reset; the
 * username itself is kept: after B8 every member has one). `keepPaymentFailure` leaves M4's lastPaymentFailedAt /
 * lastPaymentFailureReason alone (a P4 persona just wrote them); otherwise they are cleared too (p10-pastdue sets them).
 */
export async function clearP10State(
  db: PrismaClient,
  email: string,
  opts: { log?: (line: string) => void; keepPaymentFailure?: boolean } = {},
): Promise<P10ClearReport> {
  refuseShared(email);
  await checkTripwire(db, MAX_TARGET_USERS);
  const report = await db.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE email = ${email} FOR UPDATE`);
      const u = rows[0]?.id;
      if (u === undefined) throw new SeedGuardError(`no users row for ${email}; provision it first`);
      const usernameHistory = await tx.$executeRaw(Prisma.sql`DELETE FROM username_history WHERE "userId" = ${u}`);
      const milestones = await tx.$executeRaw(Prisma.sql`DELETE FROM user_milestones WHERE "userId" = ${u}`);
      const blocks = await tx.$executeRaw(Prisma.sql`DELETE FROM user_blocks WHERE "blockerId" = ${u} OR "blockedId" = ${u}`);
      const pushSubscriptions = await tx.$executeRaw(Prisma.sql`DELETE FROM push_subscriptions WHERE "userId" = ${u}`);
      const notifications = await tx.$executeRaw(Prisma.sql`DELETE FROM notifications WHERE "userId" = ${u}`);
      const exports = await tx.$executeRaw(Prisma.sql`DELETE FROM data_export_jobs WHERE "userId" = ${u}`);
      // A RUNNING row is left to its worker (the lock guard ends it); queued, finished and failed rows go.
      const jobs = await tx.$executeRaw(Prisma.sql`
        DELETE FROM jobs WHERE "userId" = ${u} AND kind::text = ANY(${[...P10_MEMBER_JOB_KINDS]}::text[]) AND status <> 'RUNNING'`);
      const reportsAbout = await tx.$executeRaw(Prisma.sql`DELETE FROM reports WHERE "reportedUserId" = ${u}`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE users SET "displayName" = NULL, bio = NULL, "countryCode" = NULL, "avatarUrl" = NULL, "avatarKey" = NULL,
               visibility = 'PUBLIC'::"ProfileVisibility", "usernameChangedAt" = NULL,
               "scheduledPlanKey" = NULL, "scheduledChangeAt" = NULL,
               "pausedAt" = NULL, "pausedFrom" = NULL, "pausedUntil" = NULL, "lastPausedAt" = NULL,
               "lastPaymentFailedAt" = CASE WHEN ${opts.keepPaymentFailure ?? false} THEN "lastPaymentFailedAt" END,
               "lastPaymentFailureReason" = CASE WHEN ${opts.keepPaymentFailure ?? false} THEN "lastPaymentFailureReason" END,
               "updatedAt" = (now() AT TIME ZONE 'UTC')
         WHERE id = ${u}`);
      return { usernameHistory, milestones, blocks, pushSubscriptions, notifications, exports, jobs, reportsAbout };
    },
    { timeout: TX_TIMEOUT_MS },
  );
  opts.log?.(
    `[personas] p10 cleared: ${report.usernameHistory} username history, ${report.milestones} milestone(s), ${report.blocks} block(s), ` +
      `${report.pushSubscriptions} push subscription(s), ${report.notifications} notification(s), ${report.exports} export(s), ` +
      `${report.jobs} job(s), ${report.reportsAbout} report(s) about the member`,
  );
  return report;
}

// ── Games ──────────────────────────────────────────────────────────────────────────────────────────────────────

function memberResult(g: P06SourceGame): P10Result {
  if (g.res === "1/2-1/2") return "draw";
  return (g.res === "1-0") === (g.c === "w") ? "win" : "loss";
}

/**
 * The persona's online games, newest first: the picks in order (each the first `count` games of its cell, filtered by
 * the member's result when the pick names one; a game is picked once), the newest ending today at the reset's whole
 * minute, one every 26 hours before it. The first `analyse` are graded by the worker.
 */
export function planOnlineGames(
  name: P10PersonaName,
  picks: readonly P10GamePick[],
  analyse: number,
  now: Date,
  games: Record<P06Cell, P06SourceGame[]> = personaSourceGames(),
): PlannedGame[] {
  const used = new Set<string>();
  const picked: P06SourceGame[] = [];
  for (const p of picks) {
    const pool = (games[p.cell] ?? []).filter((g) => !used.has(g.k) && (p.result === undefined || memberResult(g) === p.result));
    if (pool.length < p.count) {
      throw new Error(`${name}: the extract has ${pool.length} ${p.cell} games${p.result ? ` the member ${p.result}s` : ""}, ${p.count} wanted`);
    }
    for (const g of pool.slice(0, p.count)) {
      used.add(g.k);
      picked.push(g);
    }
  }
  const anchor = Math.floor(now.getTime() / 60_000) * 60_000;
  return picked.map((g, i) => ({
    key: `p10:${name}:${g.k}`,
    source: g,
    endedAt: new Date(anchor - i * 26 * 3_600_000),
    analyse: i < analyse,
  }));
}

/** The member's result counts over planned games (the rival's 3W 1D 2L). */
export function resultCounts(games: readonly PlannedGame[]): Record<P10Result, number> {
  const out: Record<P10Result, number> = { win: 0, draw: 0, loss: 0 };
  for (const g of games) out[memberResult(g.source)] += 1;
  return out;
}

async function lookupId(db: PrismaClient, sql: Prisma.Sql): Promise<bigint | null> {
  const rows = await db.$queryRaw<{ id: bigint }[]>(sql);
  return rows[0]?.id ?? null;
}

/** P3's two legend practice games (review seed fixtures, deterministic refs per member). */
async function legendFixtures(db: PrismaClient, member: SeedMember): Promise<SeedFixture[]> {
  const ctx = {
    member,
    botUserId: await lookupId(db, Prisma.sql`SELECT id FROM users WHERE code = 'CHESS_BOT_001' LIMIT 1`),
    operaPositionId: await lookupId(db, Prisma.sql`SELECT id FROM chess_positions WHERE fen = ${OPERA_FEN} LIMIT 1`),
    ktPositionId: await lookupId(db, Prisma.sql`SELECT id FROM chess_positions WHERE fen = ${KT_FEN} LIMIT 1`),
  };
  return [legendFixtureGame(ctx), legendKtFixture(ctx)];
}

/** A persona's linked Chess.com account (the fixture identity under a per-user externalId; never verified). */
async function writeLinkedAccount(db: PrismaClient, user: TargetUser, now: Date): Promise<bigint> {
  const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
    INSERT INTO linked_accounts ("userId", provider, "externalId", username, "usernameLower", "displayName", status,
        "importState", "importedCount", "autoImport", "lastSyncAt", "lastSyncOkAt", "linkedAt", "updatedAt")
    VALUES (${user.id}, 'CHESSCOM'::"ChessProvider", ${personaLinkExternalId("CHESSCOM", user.ref)}, ${CHESSCOM_FIXTURE_USER},
        ${CHESSCOM_FIXTURE_USER}, ${CHESSCOM_FIXTURE_USER}, 'ACTIVE'::"LinkStatus", 'IDLE'::"ImportState", 0, true,
        ${ts(now)}, ${ts(now)}, ${ts(new Date(now.getTime() - 30 * DAY_MS))}, ${ts(now)})
    RETURNING id`);
  return rows[0]!.id;
}

/** The newest `n` games of the Chess.com fixture account (the real mapper), as the import batch writer stores them. */
async function writeImportedGames(db: PrismaClient, user: TargetUser, accountId: bigint, games: readonly ImportedGame[], now: Date): Promise<string[]> {
  const refs: string[] = [];
  for (const g of games) {
    const externalId = personaExternalId(g.externalId, user.ref);
    const ref = seededRef(`p10-import:${externalId}`, user.ref);
    const member = g.color === "w" ? user.id : null;
    const memberBlack = g.color === "b" ? user.id : null;
    await db.$executeRaw(Prisma.sql`
      WITH ins AS (
        INSERT INTO games ("referenceId", source, "externalId", "externalUrl", mode, status, rated, "timeClass",
            "completedAt", "expiresAt", "whiteName", "blackName", "whiteRating", "blackRating", "whiteTitle", "blackTitle",
            outcome, "endMethod", result, "winnerId", "ecoCode", "openingName", moves, "moveClocksMs", "plyCount", "startPly",
            "startingFen", fen, "initialTimeSeconds", "incrementSeconds", "creatorTimeRemaining", "opponentTimeRemaining",
            "creatorId", "whitePlayerId", "blackPlayerId", "analysisStatus", "createdAt", "updatedAt")
        VALUES (${ref}, 'CHESSCOM'::"GameSource", ${externalId}, ${g.externalUrl}, 'IMPORTED', 'COMPLETED', ${g.rated},
            ${g.timeClass}::"TimeClass", ${ts(g.endedAt)}, ${ts(g.endedAt)}, ${g.whiteName}, ${g.blackName}, ${g.whiteRating},
            ${g.blackRating}, ${g.whiteTitle}, ${g.blackTitle}, ${g.outcome}::"GameWinner", ${g.endMethod}::"GameEndMethod",
            ${g.legacyResult}::"GameResult", ${g.memberWon ? user.id : null}::bigint, ${g.ecoCode}, ${g.openingName}, ${g.moves},
            ${g.moveClocksMs}::int[], ${g.plyCount}, ${g.startPly}, ${g.startingFen}, ${g.fen}, ${g.initialTimeSeconds},
            ${g.incrementSeconds}, ${g.creatorTimeRemaining}, ${g.opponentTimeRemaining}, ${user.id}, ${member}::bigint,
            ${memberBlack}::bigint, 'NONE', ${ts(now)}, ${ts(now)})
        RETURNING id)
      INSERT INTO game_players ("gameId", "userId", color, source, mode, "timeClass", rated, "endedAt", result,
          "ratingBefore", "ratingDelta", "opponentName", "opponentRating", "ecoCode", "linkedAccountId", "createdAt", "updatedAt")
      SELECT ins.id, ${user.id}, ${g.color}, 'CHESSCOM'::"GameSource", 'IMPORTED', ${g.timeClass}::"TimeClass", ${g.rated},
          ${ts(g.endedAt)}, ${g.result}::"PlayerResult", ${g.ratingBefore}, ${g.ratingDelta}, ${g.opponentName.slice(0, 40)},
          ${g.opponentRating}, ${g.ecoCode}, ${accountId}, ${ts(now)}, ${ts(now)}
        FROM ins`);
    refs.push(ref);
  }
  await db.$executeRaw(Prisma.sql`UPDATE linked_accounts SET "importedCount" = ${games.length} WHERE id = ${accountId}`);
  await db.$executeRaw(Prisma.sql`UPDATE users SET "gamesVersion" = "gamesVersion" + 1 WHERE id = ${user.id}`);
  return refs;
}

async function gameIds(db: PrismaClient, refs: readonly string[]): Promise<Map<string, bigint>> {
  const rows = await db.$queryRaw<{ id: bigint; ref: string }[]>(
    Prisma.sql`SELECT id, "referenceId" AS ref FROM games WHERE "referenceId" = ANY(${[...refs]}::text[])`,
  );
  return new Map(rows.map((r) => [r.ref, r.id]));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits until the running worker graded every game in `refs` (`games."analysisStatus"` DONE) and extracted the
 * members' mistakes from them (no EXTRACT_MISTAKES row of those games QUEUED or RUNNING); kicks it every 10 s. A FAILED
 * or SKIPPED analysis, three undelivered kicks in a row or the deadline stop the reset with what it waited for.
 */
async function waitForGrading(db: PrismaClient, refs: readonly string[], opts: P10WriteOptions, what: string): Promise<void> {
  if (refs.length === 0) return;
  const kick = opts.kick;
  if (!kick) throw new SeedGuardError(`${what}: a P10 persona with graded games needs the running analysis worker (kick)`);
  const deadline = Date.now() + (opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let lastKick = 0;
  let misses = 0;
  for (;;) {
    if (Date.now() - lastKick >= KICK_EVERY_MS) {
      lastKick = Date.now();
      if (await kick()) misses = 0;
      else if (++misses >= 3) throw new SeedGuardError(`${what}: the analysis worker was not reached 3 times in a row`);
    }
    const rows = await db.$queryRaw<{ done: number; bad: string | null; extracting: number }[]>(Prisma.sql`
      SELECT count(*) FILTER (WHERE g."analysisStatus" = 'DONE')::int AS done,
             max(g."referenceId" || ' ' || g."analysisStatus"::text) FILTER (WHERE g."analysisStatus" IN ('FAILED', 'SKIPPED')) AS bad,
             (SELECT count(*)::int FROM jobs j
               WHERE j.kind = 'EXTRACT_MISTAKES' AND j.status IN ('QUEUED', 'RUNNING')
                 AND j."gameId" IN (SELECT id FROM games WHERE "referenceId" = ANY(${[...refs]}::text[]))) AS extracting
        FROM games g WHERE g."referenceId" = ANY(${[...refs]}::text[])`);
    const r = rows[0]!;
    if (r.bad) throw new SeedGuardError(`${what}: a persona game was not graded (${r.bad})`);
    if (r.done === refs.length && r.extracting === 0) return;
    if (Date.now() > deadline) {
      throw new SeedGuardError(`${what}: timed out waiting for the worker (${r.done}/${refs.length} graded, ${r.extracting} extraction(s) left)`);
    }
    await sleep(opts.pollMs ?? 750);
  }
}

// ── Ratings ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The opponent side of a persona's rated game: a settled player at the source game's rating. */
const SETTLED_OPPONENT = { rd: 80, vol: 0.06, games: 200 } as const;

/**
 * Rates the persona's online games the way play does (verify-1 M11; WP1's request, signatures §13a): oldest first, with
 * the socket's own Glicko-2 module (`@repo/game-core/rating` `updateBothAfterGame`), the member starting at Glickman's
 * 1500 / 350 (their first rated games on Replay), each opponent a settled player at the source game's rating. Writes
 * what P9's rated finish writes on the member's side: `games.rated`, `game_players."rated"/"ratingBefore"/
 * "ratingAfter"/"ratingDelta"`, and the member's `player_ratings` row per pool (rating, RD, volatility, games, peak,
 * peakAt, the seed anchor). Exact: the member's rows of those pools are replaced. Returns the rated game count.
 */
export async function ratePersonaGames(db: PrismaClient, user: TargetUser, refs: readonly string[]): Promise<number> {
  if (refs.length === 0) return 0;
  const games = await db.$queryRaw<{ gameId: bigint; pool: string; result: string; endedAt: Date; opponentRating: number | null; color: string }[]>(Prisma.sql`
    SELECT gp."gameId", gp."timeClass"::text AS pool, gp.result::text AS result, gp."endedAt", gp."opponentRating", gp.color::text AS color
      FROM game_players gp JOIN games g ON g.id = gp."gameId"
     WHERE gp."userId" = ${user.id} AND g."referenceId" = ANY(${[...refs]}::text[]) AND g.status = 'COMPLETED'
       AND gp."timeClass" IN ('BULLET', 'BLITZ', 'RAPID')
     ORDER BY gp."endedAt", gp."gameId"`);
  const states = new Map<string, RatingState & { peakAt: Date | null }>();
  for (const g of games) {
    const me = states.get(g.pool) ?? { rating: 1500, rd: 350, vol: 0.06, games: 0, peak: null, peakAt: null };
    const opp: RatingState = { rating: g.opponentRating ?? 1500, ...SETTLED_OPPONENT, peak: null };
    const score = g.result === "WIN" ? 1 : g.result === "LOSS" ? 0 : 0.5;
    const white = g.color === "w" || g.color === "WHITE";
    const up = white ? updateBothAfterGame(me, opp, score as 0 | 0.5 | 1).w : updateBothAfterGame(opp, me, (1 - score) as 0 | 0.5 | 1).b;
    const before = Math.round(me.rating);
    const after = Math.round(up.rating);
    await db.$executeRaw(Prisma.sql`UPDATE games SET rated = true WHERE id = ${g.gameId}`);
    await db.$executeRaw(Prisma.sql`UPDATE game_players SET rated = true, "ratingBefore" = ${before}, "ratingAfter" = ${after}, "ratingDelta" = ${after - before}
      WHERE "gameId" = ${g.gameId} AND "userId" = ${user.id}`);
    states.set(g.pool, { rating: up.rating, rd: up.rd, vol: up.vol, games: up.games, peak: up.peak, peakAt: up.peak > (me.peak ?? 0) ? g.endedAt : me.peakAt });
  }
  for (const [pool, st] of states) {
    await db.$executeRaw(Prisma.sql`
      INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, peak, "peakAt", "seededFrom", "seedRating", "seedRd", "updatedAt")
      VALUES (${user.id}, ${pool}::"TimeClass", ${st.rating}, ${st.rd}, ${st.vol}, ${st.games}, ${st.peak ?? null}, ${st.peakAt ? ts(st.peakAt) : null}, NULL, 1500, 350, (now() AT TIME ZONE 'UTC'))
      ON CONFLICT ("userId", pool) DO UPDATE SET rating = EXCLUDED.rating, rd = EXCLUDED.rd, volatility = EXCLUDED.volatility, games = EXCLUDED.games,
        peak = EXCLUDED.peak, "peakAt" = EXCLUDED."peakAt", "seededFrom" = NULL, "seedRating" = 1500, "seedRd" = 350, "updatedAt" = EXCLUDED."updatedAt"`);
  }
  return games.length;
}

// ── Milestones and reports ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The §8.9 rows the evaluator awards on the persona's rows: FIRST_REVIEW (its graded games), RATING_PEAK for blitz
 * (the best blitz rating of its games), and REVIEWS_100 in progress. Written after the grading, from the database.
 */
async function writeMilestones(db: PrismaClient, user: TargetUser): Promise<number> {
  const [facts] = await db.$queryRaw<{ reviewed: number; firstRef: string | null; blitzPeak: number | null }[]>(Prisma.sql`
    SELECT count(*) FILTER (WHERE g."analysisStatus" = 'DONE')::int AS reviewed,
           (array_agg(g."referenceId" ORDER BY gp."endedAt" DESC) FILTER (WHERE g."analysisStatus" = 'DONE'))[1] AS "firstRef",
           max(COALESCE(gp."ratingAfter", gp."ratingBefore")) FILTER (WHERE gp."timeClass" = 'BLITZ' AND gp.source = 'REPLAY')::int AS "blitzPeak"
      FROM game_players gp JOIN games g ON g.id = gp."gameId"
     WHERE gp."userId" = ${user.id}`);
  if (!facts || facts.reviewed < 1 || facts.blitzPeak === null) {
    throw new SeedGuardError("p10-profile: the milestones need a graded game and a blitz rating (the games were not written)");
  }
  const rows: Prisma.Sql[] = [
    Prisma.sql`(${user.id}, 'FIRST_REVIEW', '', 'First game reviewed', NULL, ${`/review/${facts.firstRef}`}, ${facts.reviewed}, 1, ${true})`,
    Prisma.sql`(${user.id}, 'RATING_PEAK', 'blitz', ${`New blitz high: ${facts.blitzPeak}`}, ${`Peak ${facts.blitzPeak} in blitz`}, '/profile', 1, 1, ${true})`,
    Prisma.sql`(${user.id}, 'REVIEWS_100', '', 'First 100 games reviewed', NULL, NULL, ${facts.reviewed}, 100, ${false})`,
  ];
  return db.$executeRaw(Prisma.sql`
    INSERT INTO user_milestones ("userId", kind, key, title, detail, href, progress, target, "achievedAt", "notifiedAt", "defVersion", "updatedAt")
    SELECT v.u, v.kind, v.key, v.title, v.detail, v.href, v.progress, v.target,
           CASE WHEN v.achieved THEN (now() AT TIME ZONE 'UTC') END, CASE WHEN v.achieved THEN (now() AT TIME ZONE 'UTC') END,
           1, (now() AT TIME ZONE 'UTC')
      FROM (VALUES ${Prisma.join(rows)}) AS v(u, kind, key, title, detail, href, progress, target, achieved)`);
}

/** The deletion fixture's reports: one the member made about the partner, an OPEN and a DISMISSED one about the member. */
async function writeReports(db: PrismaClient, user: TargetUser, partner: TargetUser, now: Date): Promise<number> {
  const ref = (k: string) => seededRef(`p10-report:${k}`, user.ref);
  return db.$executeRaw(Prisma.sql`
    INSERT INTO reports ("referenceId", "reporterId", "targetType", "targetRef", "reportedUserId", reason, note, status, "createdAt", "resolvedAt")
    VALUES (${ref("made")}, ${user.id}, 'USER'::"ReportTarget", ${partner.ref}, ${partner.id}, 'ABUSE'::"ReportReason",
            'Persona fixture: a report the member made', 'OPEN'::"ReportStatus", ${ts(new Date(now.getTime() - DAY_MS))}, NULL),
           (${ref("open")}, ${partner.id}, 'USER'::"ReportTarget", ${user.ref}, ${user.id}, 'INAPPROPRIATE_NAME'::"ReportReason",
            'Persona fixture: an open report about the member', 'OPEN'::"ReportStatus", ${ts(new Date(now.getTime() - 2 * DAY_MS))}, NULL),
           (${ref("dismissed")}, ${partner.id}, 'USER'::"ReportTarget", ${user.ref}, ${user.id}, 'CHEATING'::"ReportReason",
            'Persona fixture: a dismissed report about the member', 'DISMISSED'::"ReportStatus", ${ts(new Date(now.getTime() - 9 * DAY_MS))},
            ${ts(new Date(now.getTime() - 8 * DAY_MS))})
    ON CONFLICT ("referenceId") DO NOTHING`);
}

// ── Write ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Applies a P10 persona to `email` exactly (see the header). */
export async function writeP10Persona(db: PrismaClient, email: string, personaName: string, opts: P10WriteOptions): Promise<P10PersonaReport> {
  refuseShared(email);
  const state: P10PersonaState = getP10PersonaState(personaName);
  const now = opts.now ?? new Date();
  const log = opts.log ?? (() => undefined);
  const what = `persona ${state.name}`;
  if (opts.slot !== "S" && isForbiddenPoolSlot(opts.slot)) {
    throw new SeedGuardError(`refusing: pool user ${opts.slot} holds the staging seed (pool users 17-24 are never reset)`);
  }
  const needsPartner = state.online?.against === "partner" || state.reports;
  if (needsPartner) {
    if (!opts.partnerEmail || opts.partnerSlot === undefined) throw new SeedGuardError(`${what} plays the slot partner: a pool user (not S) is needed`);
    if (isForbiddenPoolSlot(opts.partnerSlot)) {
      throw new SeedGuardError(`refusing: the slot partner pool user ${opts.partnerSlot} holds the staging seed (17-24)`);
    }
    refuseShared(opts.partnerEmail);
  }
  await checkTripwire(db, MAX_TARGET_USERS);
  const user = await targetUser(db, email);
  const partner = needsPartner ? await targetUser(db, opts.partnerEmail!) : null;
  if (partner && partner.id === user.id) throw new SeedGuardError(`${what}: the slot partner is the member itself`);

  // 1. Every P10 row and the M10 columns (M4's failed-renewal columns too: p10-pastdue writes them below).
  const cleared = await clearP10State(db, email, { log });

  // 2. The persona's columns and preferences.
  const username = state.usernamePrefix ? p10Username(state.usernamePrefix, opts.slot) : null;
  const pausedFrom = state.pause ? new Date(now.getTime() - P10_PAUSE.fromAgoMs) : null;
  const pausedUntil = state.pause ? new Date(now.getTime() + P10_PAUSE.untilInMs) : null;
  const switchAt = state.scheduledSwitch ? new Date(now.getTime() + P10_SWITCH.periodEndInMs) : null;
  const failedAt = state.paymentFailed ? new Date(now.getTime() - P10_PAYMENT_FAILURE.agoMs) : null;
  await db.$transaction(
    async (tx) => {
      if (username) {
        // Another member holding the key would be a stale persona username of a deleted pool slot: free it first.
        await tx.$executeRaw(Prisma.sql`
          UPDATE users SET username = NULL, "usernameKey" = NULL WHERE "usernameKey" = ${username.toLowerCase()} AND id <> ${user.id}`);
        await tx.$executeRaw(Prisma.sql`UPDATE users SET username = ${username}, "usernameKey" = ${username.toLowerCase()} WHERE id = ${user.id}`);
      }
      if (state.timeZone) await tx.$executeRaw(Prisma.sql`UPDATE users SET "timeZone" = ${state.timeZone} WHERE id = ${user.id}`);
      await tx.$executeRaw(Prisma.sql`
        UPDATE users SET "pausedFrom" = ${ts(pausedFrom)}, "pausedUntil" = ${ts(pausedUntil)}, "lastPausedAt" = ${ts(pausedFrom)},
               "scheduledPlanKey" = ${state.scheduledSwitch ? P10_SWITCH.planKey : null}, "scheduledChangeAt" = ${ts(switchAt)},
               "currentPeriodEnd" = CASE WHEN ${state.scheduledSwitch} THEN ${ts(switchAt)} ELSE "currentPeriodEnd" END,
               "lastPaymentFailedAt" = ${ts(failedAt)}, "lastPaymentFailureReason" = ${state.paymentFailed ? P10_PAYMENT_FAILURE.reason : null}
         WHERE id = ${user.id}`);
      if (state.defaultPrefs) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE user_settings SET prefs = '{}'::jsonb, "prefsVersion" = "prefsVersion" + 1, "reminderUtcMinute" = NULL,
                 "quietStartUtcMinute" = NULL, "quietEndUtcMinute" = NULL, "emailOptIns" = '{}', "pushOptIns" = '{}',
                 "updatedAt" = (now() AT TIME ZONE 'UTC')
           WHERE "userId" = ${user.id} AND (prefs <> '{}'::jsonb OR "reminderUtcMinute" IS NOT NULL OR "quietStartUtcMinute" IS NOT NULL
                 OR "quietEndUtcMinute" IS NOT NULL OR cardinality("emailOptIns") > 0 OR cardinality("pushOptIns") > 0)`);
      }
    },
    { timeout: TX_TIMEOUT_MS },
  );

  // 3. Games.
  const gameRefs: string[] = [];
  let imported = 0;
  let analysed = 0;
  if (state.clearGames) {
    const n = await clearMemberGames(db, email);
    // The ratings were earned by those games: they go with them (ratePersonaGames writes this persona's own).
    await db.$executeRaw(Prisma.sql`DELETE FROM player_ratings WHERE "userId" = ${user.id}`);
    log(`[personas] p10 ${state.name}: cleared ${n} game(s) and their ratings`);
  }
  if (state.linkedAccount || state.noLinkedAccount) {
    // Exact: the member's links (and with them the imported games' link ids) are this persona's only (or none).
    await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE id IN (SELECT gp."gameId" FROM game_players gp WHERE gp."userId" = ${user.id} AND gp.source <> 'REPLAY')
      AND NOT EXISTS (SELECT 1 FROM game_players o WHERE o."gameId" = games.id AND o."userId" <> ${user.id})`);
    await db.$executeRaw(Prisma.sql`DELETE FROM linked_accounts WHERE "userId" = ${user.id}`);
  }
  const member: SeedMember = { id: user.id, ref: user.ref, name: user.name.slice(0, 40), rating: null };
  if (state.online) {
    const planned = planOnlineGames(state.name, state.online.picks, state.online.analyse, now);
    let opponent: SeedMember;
    if (state.online.against === "partner") {
      opponent = { id: partner!.id, ref: partner!.ref, name: partner!.name.slice(0, 40), rating: null };
    } else {
      const created = (await ensureSeedUser(db, { ...P06_OPPONENT }, true)).member;
      if (!created) throw new SeedGuardError("the persona opponent could not be created");
      opponent = created;
    }
    const fixtures = planned.map((g) => ({ planned: g, fixture: personaFixture(member, opponent, g, { noClocks: false }) }));
    await writeFixtures(db, fixtures.map((f) => f.fixture));
    gameRefs.push(...fixtures.map((f) => f.fixture.game.ref));
    const toGrade = fixtures.filter((f) => f.planned.analyse).map((f) => f.fixture.game.ref);
    if (toGrade.length > 0) {
      const ids = await gameIds(db, toGrade);
      await db.$transaction(
        toGrade.map((ref) => db.$queryRaw(enqueueAnalysisSql({ gameId: ids.get(ref)!, gameRef: ref, priority: JOB_PRIORITY.GAME_ENDED, reason: "live_end" }))),
      );
      log(`[personas] p10 ${state.name}: wrote ${fixtures.length} online game(s), grading ${toGrade.length} through the worker`);
      await waitForGrading(db, toGrade, opts, what);
      analysed = toGrade.length;
    }
    // Rated like play rates them, so the own profile's chart and the stats read real rated rows (verify-1 M11).
    const rated = await ratePersonaGames(db, user, fixtures.map((f) => f.fixture.game.ref));
    log(`[personas] p10 ${state.name}: rated ${rated} online game(s)`);
  }
  if (state.legendGames) {
    const legends = await legendFixtures(db, member);
    await writeFixtures(db, legends);
    gameRefs.push(...legends.map((f) => f.game.ref));
  }
  if (state.linkedAccount) {
    const accountId = await writeLinkedAccount(db, user, now);
    if (state.importedGames > 0) {
      const games = fixtureGames("chesscom-knightowl_88").slice(0, state.importedGames);
      const refs = await writeImportedGames(db, user, accountId, games, now);
      gameRefs.push(...refs);
      imported = refs.length;
    }
  }

  // 4. Milestones and reports.
  const milestones = state.milestones ? await writeMilestones(db, user) : 0;
  const reports = state.reports && partner ? await writeReports(db, user, partner, now) : 0;

  const report: P10PersonaReport = { persona: state.name, userId: user.id, userRef: user.ref, username, cleared, gameRefs, analysed, imported, milestones, reports };
  log(
    `[personas] p10 ${state.name}: username ${username ?? "(kept)"}, ${gameRefs.length} game(s) (${analysed} graded, ${imported} imported), ` +
      `${milestones} milestone(s), ${reports} report(s)`,
  );
  return report;
}
