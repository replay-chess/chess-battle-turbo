/* eslint-disable @typescript-eslint/no-explicit-any -- acks, events and rows are checked by assertions */
// Matchmaking and rated live games against Postgres (phase-09 plan 12.3, the 15 cases): the production composition
// (src/boot.ts: outbox, journal, queue store, rating cache) in-process on a random port with TIMING_PROFILE=fast
// (widen and merge at 2 s, a wider step every second, any rating at 6 s, timeout 12 s, countdown 1 s, join window 3 s), socket.io clients with real v2 tokens (minted
// with the test key ring, optional `r` and `e2eRun` claims), the server's own client as replay_realtime
// (TEST_REALTIME_DATABASE_URL), and pg_stat_statements for the statement counts. Every test runs in its own e2eRun
// namespace, so no two tests' members can pair. Skipped unless TEST_DATABASE_URL is set; refuses any non-local host.
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { Prisma } from "@repo/db";
import { createLiveGame } from "@repo/db/games";
import { finishGame, liveGameLockSql, type FinishGameInput, type SqlClient } from "@repo/db/live";
import { mintSocketToken, parseSocketKeyRing, verifySocketTokenDetailed, type RatingClaim } from "@repo/contracts/socket/token";
import { QueueJoinOk, QueueMatchedEvent, QueueStatusEvent, QueueTimeoutEvent } from "@repo/contracts/socket/queue";
import { GameResultEvent } from "@repo/contracts/socket/events";
import { seedsFor } from "@repo/game-core/rating/seed";
import { QUEUE_CONFIG_FAST } from "@repo/game-core/matchmaking/config";
import { positionOfTheDay } from "@repo/game-core/matchmaking/position-of-day";
import type { LegendPoolEntry } from "@repo/game-core/matchmaking/types";
import { edgeEloForWhite, updateBothAfterGame } from "@repo/game-core/rating";
import type { Socket as ClientSocket } from "socket.io-client";
import { CREATE_FAILED_MESSAGE, IN_GAME_MESSAGE } from "../src/queue/Matchmaker";
import { SOCKET_TOKEN_SECRET, client, closeAllClients, cmd, delay, move, testTiming, until, waitFor, type User } from "./helpers";
import {
  DB_SKIP,
  REALTIME_URL,
  adminDb,
  disconnectAdmin,
  makeUser,
  socketDb,
  startDbServer,
  type CountedDb,
  type DbServer,
} from "./db";

const KEYS = parseSocketKeyRing(SOCKET_TOKEN_SECRET);
let runN = 0;
/** A fresh e2eRun namespace per test (APP_ENV=test): only sockets of the same namespace can pair. */
const newRun = () => `wpc${process.pid}x${++runN}x${Math.floor(Math.random() * 1e6)}`;

function mint(u: User, opts: { e2eRun?: string; r?: RatingClaim; ent?: number } = {}): string {
  return mintSocketToken(
    {
      sub: u.ref,
      env: "test",
      ent: opts.ent ?? Math.floor(Date.now() / 1000) + 86_400,
      role: "user",
      name: u.name,
      ...(opts.e2eRun ? { e2eRun: opts.e2eRun } : {}),
      // The web mints `r` only while play-hub-v3 is on, and the queue refuses a token without it: `{}` is a claim with
      // no pool (the cold path: the socket reads the member's rows).
      r: opts.r ?? {},
    },
    KEYS,
    Date.now(),
  ).token;
}

async function open(url: string, u: User, opts: Parameters<typeof mint>[1] = {}): Promise<ClientSocket> {
  const socket = client(url, { token: mint(u, opts), proto: 2 });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", (err) => reject(err));
  });
  return socket;
}

/** One `queue:join`, as sent. */
const joinOnce = (s: ClientSocket, tc: string, extra: Record<string, unknown> = {}) =>
  cmd(s, "queue:join", { tc, position: "start", color: "random", ...extra });

/**
 * `queue:join` as the client sends it (useQueue): a `rate_limited` inside the per-user JOIN_RATE window (≤ 2 s) is sent
 * again after `retryAfterMs`, silently. Longer waits (the abort cooldown) come back to the caller.
 */
async function join(s: ClientSocket, tc: string, extra: Record<string, unknown> = {}): Promise<any> {
  for (let i = 0; ; i++) {
    const ack: any = await joinOnce(s, tc, extra);
    if (ack.ok || ack.code !== "rate_limited" || ack.retryAfterMs > 2_000 || i >= 3) return ack;
    await delay(ack.retryAfterMs + 25);
  }
}

/** Calls by the socket's role in this database (pg_stat_statements), optionally filtered by query text. */
async function roleCalls(like = "%"): Promise<number> {
  const role = decodeURIComponent(new URL(REALTIME_URL!).username);
  const rows = await adminDb().$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT COALESCE(sum(s.calls), 0)::int AS n
      FROM pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid
     WHERE r.rolname = ${role} AND s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
       AND s.query LIKE ${like}`);
  return rows[0]!.n;
}

async function gameOf(gameRef: string): Promise<any> {
  const rows = await adminDb().$queryRaw<any[]>(Prisma.sql`
    SELECT id, mode::text AS mode, rated, "timeClass"::text AS "timeClass", status::text AS status, phase::text AS phase,
           "expiresAt", "phaseEndsAt", "whiteName", "blackName", "whiteRating", "blackRating", meta,
           "whitePlayerId", "blackPlayerId", "initialTimeSeconds", "incrementSeconds", "endMethod"::text AS "endMethod"
      FROM games WHERE "referenceId" = ${gameRef}`);
  return rows[0];
}

async function playersOf(gameId: bigint): Promise<any[]> {
  return adminDb().$queryRaw<any[]>(Prisma.sql`
    SELECT "userId", color, rated, result::text AS result, "ratingBefore", "ratingAfter", "ratingDelta"
      FROM game_players WHERE "gameId" = ${gameId} ORDER BY color DESC`);
}

async function ratingRow(userId: bigint, pool = "BLITZ"): Promise<any> {
  const rows = await adminDb().$queryRaw<any[]>(Prisma.sql`
    SELECT rating, rd, volatility, games, peak, "seededFrom", "seedRating", "seedRd", "updatedAt"
      FROM player_ratings WHERE "userId" = ${userId} AND pool = ${pool}::"TimeClass"`);
  return rows[0] ?? null;
}

/** Seed rows as the product's seed rule writes them (`seedsFor` → games 0, anchors = values; plan 8.7). */
async function seedRatings(userId: bigint, chesscom: { blitz?: { rating: number; games: number } }, games = 0): Promise<void> {
  for (const s of seedsFor({ chesscom })) {
    await adminDb().$executeRaw(Prisma.sql`
      INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, "seededFrom", "seedRating", "seedRd", "updatedAt")
      VALUES (${userId}, ${s.pool}::"TimeClass", ${s.rating}, ${s.rd}, ${s.volatility}, ${games}, ${s.seededFrom}, ${s.rating},
              ${s.rd}, (now() AT TIME ZONE 'UTC'))`);
  }
}

/** An established member's row (games played, low RD), as many finishes leave it. */
async function establishedRating(userId: bigint, pool: "BLITZ" | "RAPID", rating: number, rd: number, games: number): Promise<void> {
  await adminDb().$executeRaw(Prisma.sql`
    INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, "seedRating", "seedRd", "updatedAt")
    VALUES (${userId}, ${pool}::"TimeClass", ${rating}, ${rd}, 0.06, ${games}, 1500, 350, (now() AT TIME ZONE 'UTC'))`);
}

/** Calls per statement text of the socket's role (pg_stat_statements), for diffs that can name the extra statement. */
async function roleStatements(): Promise<Map<string, number>> {
  const role = decodeURIComponent(new URL(REALTIME_URL!).username);
  const rows = await adminDb().$queryRaw<{ query: string; n: number }[]>(Prisma.sql`
    SELECT s.query, sum(s.calls)::int AS n
      FROM pg_stat_statements s JOIN pg_roles r ON r.oid = s.userid
     WHERE r.rolname = ${role} AND s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
     GROUP BY s.query`);
  return new Map(rows.map((r) => [r.query, r.n]));
}

function statementDiff(before: Map<string, number>, after: Map<string, number>): { query: string; calls: number }[] {
  const out: { query: string; calls: number }[] = [];
  for (const [query, n] of after) if (n - (before.get(query) ?? 0) > 0) out.push({ query, calls: n - (before.get(query) ?? 0) });
  return out;
}

/**
 * Faults for the server's createMatchedGame statements: `steps` first (a number runs the REAL statement and delivers its
 * response that many ms later, as a slow network would; an Error rejects without running it), then `fail` (rejects).
 */
interface Faults {
  fail: (Error & { code?: string })[];
  steps: (number | Error)[];
}

function withFaults(sql: CountedDb, faults: Faults): CountedDb {
  const wrapped = new Proxy(sql.db, {
    get(target, prop, receiver) {
      if (prop === "$queryRaw") {
        return (query: Prisma.Sql) => {
          if (/WITH lk AS[\s\S]*cap AS/.test(query.sql)) {
            const step = faults.steps.shift();
            if (typeof step === "number") {
              return target.$queryRaw(query).then(async (rows: unknown) => {
                await delay(step);
                return rows;
              });
            }
            if (step) return Promise.reject(step);
            if (faults.fail.length > 0) return Promise.reject(faults.fail.shift());
          }
          return target.$queryRaw(query);
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return { ...sql, db: wrapped };
}

/** Every games row of a pair (any status), oldest first. */
async function gamesOfPair(x: User, y: User): Promise<any[]> {
  return adminDb().$queryRaw<any[]>(Prisma.sql`
    SELECT id, "referenceId" AS ref, status::text AS status, phase::text AS phase, meta FROM games
     WHERE "whitePlayerId" IN (${x.id}, ${y.id}) AND "blackPlayerId" IN (${x.id}, ${y.id}) ORDER BY id`);
}

/** Both members queue in one namespace and match; resolves with both `queue:matched` events. */
async function matchPair(server: DbServer, a: User, b: User, run: string, tc = "5+3") {
  const A = await open(server.url, a, { e2eRun: run });
  const B = await open(server.url, b, { e2eRun: run });
  const ma = waitFor<any>(A, "queue:matched", 5_000);
  const mb = waitFor<any>(B, "queue:matched", 5_000);
  const ja = await join(A, tc);
  const jb = await join(B, tc);
  assert.equal(ja.ok, true, JSON.stringify(ja));
  assert.equal(jb.ok, true, JSON.stringify(jb));
  return { A, B, ja, jb, ma: await ma, mb: await mb };
}

describe("queue (Postgres, fast timings)", { skip: DB_SKIP }, () => {
  let server: DbServer;
  /** The server's client, wrapped: `fail` makes the next createMatchedGame statements throw (cases 10). */
  const faults: Faults = { fail: [], steps: [] };

  before(async () => {
    // A small pg_stat_statements for this database (reading the view with texts is slow when it is large).
    await adminDb().$queryRaw(Prisma.sql`
      SELECT pg_stat_statements_reset(0, (SELECT oid FROM pg_database WHERE datname = current_database()), 0)`);
    server = await startDbServer({ sql: withFaults(socketDb(), faults) });
  });
  afterEach(() => {
    faults.fail = [];
    faults.steps = [];
    closeAllClients();
  });
  after(async () => {
    await server.close();
    await disconnectAdmin();
  });

  test("1. two members in one bucket: one game, opposite colours, the right row; ONE statement for the whole search", async () => {
    const run = newRun();
    const a = await makeUser("qa");
    const b = await makeUser("qb");
    // Known to this process (each searched once before): the search itself must not touch the database.
    for (const u of [a, b]) {
      const s = await open(server.url, u, { e2eRun: `${run}warm${u.ref.slice(-4)}` });
      assert.equal((await join(s, "5+3")).ok, true);
      await cmd(s, "queue:leave", {});
      s.close();
    }
    const before = await roleCalls();
    const queriesBefore = server.sql.queries();
    const { A, B, ja, ma, mb } = await matchPair(server, a, b, run);
    const during = (await roleCalls()) - before;
    assert.equal(during, 1, "exactly 1 statement from the first join to queue:matched (pg_stat_statements)");
    assert.equal(server.sql.queries() - queriesBefore, 1, "the server's client sent 1 statement");
    assert.equal((await roleCalls("%WITH lk AS%cap AS%INSERT INTO games%")) >= 1, true);
    assert.ok(QueueJoinOk.safeParse(ja).success, "the ack matches the contract");
    assert.equal(ja.range.plusMinus, 100);
    assert.equal(ja.studySeconds, 0);
    assert.equal(ja.preview, null);
    assert.ok(QueueMatchedEvent.safeParse(ma).success && QueueMatchedEvent.safeParse(mb).success);
    assert.equal(ma.gameRef, mb.gameRef, "the same game");
    assert.equal(ma.pairCap, undefined, "a rated match carries no pair-cap note");
    assert.notEqual(ma.you, mb.you, "opposite colours");
    assert.equal(ma.opponent.ref, b.ref);
    assert.equal(mb.opponent.ref, a.ref);
    assert.equal(ma.rated, true);
    assert.equal(ma.merged, false);
    assert.ok(ma.startsAt > ma.serverNow - 50, "startsAt = match time + countdown");

    const g = await gameOf(ma.gameRef);
    assert.equal(g.mode, "ONLINE");
    assert.equal(g.rated, true);
    assert.equal(g.timeClass, "BLITZ");
    assert.equal(g.status, "IN_PROGRESS");
    assert.equal(g.phase, "WAITING");
    assert.ok(g.expiresAt instanceof Date && g.expiresAt.getTime() > Date.now() + 23 * 3600_000);
    assert.equal(g.initialTimeSeconds, 300);
    assert.equal(g.incrementSeconds, 3);
    const white = ma.you === "w" ? a : b;
    const black = ma.you === "w" ? b : a;
    assert.equal(g.whiteName, white.name);
    assert.equal(g.blackName, black.name);
    assert.equal(g.whiteRating, 1500);
    assert.equal(g.meta.source, "queue");
    assert.equal(typeof g.meta.notBefore, "number");
    assert.equal(g.phaseEndsAt.getTime(), g.meta.notBefore + 3_000, "join deadline = startsAt + ONLINE_JOIN_WINDOW_MS (fast)");
    const players = await playersOf(g.id);
    assert.equal(players.length, 2);
    for (const p of players) {
      assert.equal(p.rated, true);
      assert.equal(p.ratingBefore, 1500);
    }

    // The session was built from the match: neither game:join loads the row.
    const loads = () => roleCalls("%LEFT JOIN LATERAL%FROM player_ratings r%");
    const beforeJoin = await loads();
    const jw = await cmd(ma.you === "w" ? A : B, "game:join", { ref: ma.gameRef });
    const jbk = await cmd(ma.you === "w" ? B : A, "game:join", { ref: ma.gameRef });
    assert.equal(jw.ok && jbk.ok, true);
    assert.equal((await loads()) - beforeJoin, 0, "the first game:join needs no read");
    assert.equal(jw.state.rated, true);
    assert.match(jw.state.header.right, /· rated$/);
    assert.equal(jw.state.players.w.provisional, true);
    assert.ok(jw.state.stakes && typeof jw.state.stakes.win === "number" && jw.state.stakes.loss < 0, "the viewer's stakes");
  });

  test("2. 5+3 and 3+2 pair only after mergeAt, on the older entry's 5+3, merged for both; 5+3 and 10+0 never", async () => {
    const run = newRun();
    const a = await makeUser("m53");
    const b = await makeUser("m32");
    const c = await makeUser("c53");
    const d = await makeUser("d100");
    const A = await open(server.url, a, { e2eRun: run });
    const B = await open(server.url, b, { e2eRun: run });
    const C = await open(server.url, c, { e2eRun: `${run}r` });
    const D = await open(server.url, d, { e2eRun: `${run}r` });
    const ma = waitFor<any>(A, "queue:matched", 6_000);
    const mb = waitFor<any>(B, "queue:matched", 6_000);
    const ta = await join(A, "5+3");
    await delay(150);
    await join(B, "3+2");
    const tc = waitFor<any>(C, "queue:timeout", 15_000);
    const td = waitFor<any>(D, "queue:timeout", 15_000);
    const jc = await join(C, "5+3");
    const jd = await join(D, "10+0");
    assert.notEqual(jc.poolKey, jd.poolKey, "blitz and rapid buckets");
    const [eva, evb] = [await ma, await mb];
    assert.ok(Date.now() - ta.joinedAt >= 2_000, "not before mergeAt");
    assert.equal(eva.gameRef, evb.gameRef);
    assert.equal(eva.preset, "5+3");
    assert.equal(evb.preset, "5+3");
    assert.equal(eva.merged, true);
    assert.equal(evb.merged, true);
    const g = await gameOf(eva.gameRef);
    assert.equal(g.initialTimeSeconds, 300);
    assert.equal(g.incrementSeconds, 3);
    assert.ok(QueueTimeoutEvent.safeParse(await tc).success);
    assert.ok(QueueTimeoutEvent.safeParse(await td).success);
  });

  test("3. different e2eRun claims never pair; APP_ENV=production refuses the claim at verify", async () => {
    const a = await makeUser("ea");
    const b = await makeUser("eb");
    const A = await open(server.url, a, { e2eRun: newRun() });
    const B = await open(server.url, b, { e2eRun: newRun() });
    let matched = 0;
    A.on("queue:matched", () => matched++);
    B.on("queue:matched", () => matched++);
    const ja = await join(A, "5+3");
    const jb = await join(B, "5+3");
    assert.notEqual(ja.poolKey, jb.poolKey);
    await delay(1_500);
    assert.equal(matched, 0, "equal ratings, same preset, different namespaces: no pair");
    const prodToken = mintSocketToken(
      { sub: a.ref, env: "test", ent: Math.floor(Date.now() / 1000) + 600, role: "user", name: a.name, e2eRun: "x1" },
      KEYS,
      Date.now(),
    ).token;
    const verdict = verifySocketTokenDetailed(prodToken, KEYS, Date.now(), "production");
    assert.equal(verdict.ok, false);
  });

  test("4. a non-member token → not_member", async () => {
    const u = await makeUser("nm");
    const S = await open(server.url, u, { e2eRun: newRun(), ent: 0 });
    const ack = await join(S, "5+3");
    assert.deepEqual({ ok: ack.ok, code: ack.code }, { ok: false, code: "not_member" });
    assert.equal(server.booted.handle.queue.entryOf(u.ref), null);
  });

  test("5. the same member from a second socket: the first gets queue:moved; one entry remains; 1 join per 2 s per user", async () => {
    const q0 = () => server.booted.handle.queue;
    const run = newRun();
    const u = await makeUser("tabs");
    const S1 = await open(server.url, u, { e2eRun: run });
    const S2 = await open(server.url, u, { e2eRun: run });
    const moved = waitFor<any>(S1, "queue:moved", 5_000);
    const j1 = await join(S1, "5+3");
    // Plan 7.3 / 11.2: one join per 2 s per USER, not per socket (verify-1 security F3: 6 sockets got 6 joins in 0.7 s).
    const flood = await joinOnce(S2, "5+3");
    assert.equal(flood.ok, false);
    assert.equal(flood.code, "rate_limited");
    assert.ok(flood.retryAfterMs > 0 && flood.retryAfterMs <= 2_000, JSON.stringify(flood));
    assert.equal(q0().entryOf(u.ref)?.socketId, S1.id, "the refused join did not move the search");
    const j2 = await join(S2, "5+3");
    assert.deepEqual(await moved, {});
    assert.equal(j2.joinedAt, j1.joinedAt, "the search continues in the new tab");
    const q = server.booted.handle.queue;
    assert.equal(q.entryOf(u.ref)?.socketId, S2.id);
    await cmd(S1, "queue:leave", {});
    assert.ok(q.entryOf(u.ref), "a leave from the replaced socket does not cancel the new tab's search");
    await cmd(S2, "queue:leave", {});
    assert.equal(q.entryOf(u.ref), null);
  });

  test("5b. regression: parallel joins (verify-2 R2-1): while the first join's identity read is in flight, the others are refused", async () => {
    const q = server.booted.handle.queue;
    const run = newRun();
    const u = await makeUser("par"); // no row and unknown to this process: the join awaits its identity read
    const sockets = await Promise.all(Array.from({ length: 6 }, () => open(server.url, u, { e2eRun: run })));
    const moved = sockets.map((s) => {
      let n = 0;
      s.on("queue:moved", () => (n += 1));
      return () => n;
    });
    const acks: any[] = await Promise.all(sockets.map((s) => joinOnce(s, "5+3")));
    const codes = acks.map((a) => (a.ok ? "ok" : a.code));
    assert.deepEqual(
      codes.filter((c) => c === "ok").length,
      1,
      `one join gets through, the rest are rate_limited: ${JSON.stringify(codes)}`,
    );
    assert.deepEqual(codes.filter((c) => c !== "ok"), Array(5).fill("rate_limited"));
    for (const a of acks) if (!a.ok) assert.ok(a.retryAfterMs > 0 && a.retryAfterMs <= 2_000, JSON.stringify(a));
    await delay(200);
    assert.equal(moved.reduce((n, f) => n + f(), 0), 0, "no search was replaced (no queue:moved)");
    const winner = sockets[acks.findIndex((a) => a.ok)]!;
    assert.equal(q.entryOf(u.ref)?.socketId, winner.id);
    await cmd(winner, "queue:leave", {});
  });

  test("6. disconnect: dropped after the grace; a reconnect within it keeps the entry; `since` keeps the elapsed time", async () => {
    const run = newRun();
    const u = await makeUser("dc");
    const q = server.booted.handle.queue;
    const S1 = await open(server.url, u, { e2eRun: run });
    const j1 = await join(S1, "5+3");
    S1.close();
    await until(() => q.entryOf(u.ref)?.connected === false, 2_000, "the entry marked disconnected");
    const S2 = await open(server.url, u, { e2eRun: run });
    const j2 = await join(S2, "5+3", { since: j1.joinedAt });
    assert.equal(j2.joinedAt, j1.joinedAt, "kept within the grace");
    assert.equal(q.entryOf(u.ref)?.connected, true);
    S2.close();
    await until(() => q.entryOf(u.ref) === null, 3_000, "dropped after DISCONNECT_GRACE_MS (1 s fast)");
    const S3 = await open(server.url, u, { e2eRun: run });
    const j3 = await join(S3, "5+3", { since: j1.joinedAt });
    assert.equal(j3.joinedAt, j1.joinedAt, "a reconnect with `since` keeps the elapsed time");
    const stale = await open(server.url, await makeUser("st"), { e2eRun: run });
    const old = await join(stale, "3+0", { since: Date.now() - 140_000 });
    assert.ok(old.joinedAt > Date.now() - 5_000, "a `since` older than 130 s starts a new search");
  });

  test("7. fix-r25: one queue:status per step from 2 s (±200 … ±500, then any rating at 6 s) and timeout at 12 s (fast profile)", async () => {
    const u = await makeUser("alone");
    const S = await open(server.url, u, { e2eRun: newRun() });
    const statuses: any[] = [];
    S.on("queue:status", (p) => statuses.push(p));
    const timeout = waitFor<any>(S, "queue:timeout", 15_000);
    const ack = await join(S, "3+2");
    const t = await timeout;
    assert.deepEqual(statuses.map((x) => [x.range.plusMinus, x.range.any === true]), [[200, false], [300, false], [400, false], [500, false], [500, true]], "one queue:status per step");
    for (const x of statuses) assert.ok(QueueStatusEvent.safeParse(x).success);
    assert.deepEqual(
      { widened: statuses[0].widened, merged: statuses[0].merged, plusMinus: statuses[0].range.plusMinus, group: statuses[0].group },
      { widened: true, merged: true, plusMinus: 200, group: "blitz" },
    );
    assert.ok(t.searchedMs >= 12_000 && t.searchedMs < 13_500, `searchedMs ${t.searchedMs}`);
    assert.equal(ack.timeoutAt - ack.joinedAt, QUEUE_CONFIG_FAST.TIMEOUT_MS);
    assert.equal(t.poolKey, ack.poolKey);
    assert.equal(server.booted.handle.queue.entryOf(u.ref), null);
  });

  test("8. a member in a live rated game → already_in_game with its ref", async () => {
    const run = newRun();
    const a = await makeUser("la");
    const b = await makeUser("lb");
    const { A, ma } = await matchPair(server, a, b, run);
    await delay(2_050); // the per-socket join window (1 per 2 s)
    const ack = await join(A, "5+3");
    assert.deepEqual({ ok: ack.ok, code: ack.code, gameRef: ack.gameRef }, { ok: false, code: "already_in_game", gameRef: ma.gameRef });
  });

  test("9. three no-shows in 10 min → rate_limited with retryAfterMs", async () => {
    const x = await makeUser("noshow");
    const y = await makeUser("present");
    const run = newRun();
    const X = await open(server.url, x, { e2eRun: run });
    const Y = await open(server.url, y, { e2eRun: run });
    for (let i = 0; i < 3; i++) {
      const mx = waitFor<any>(X, "queue:matched", 5_000);
      const my = waitFor<any>(Y, "queue:matched", 5_000);
      if (i > 0) await delay(2_050); // the per-socket join window
      assert.equal((await join(X, "1+0")).ok, true);
      assert.equal((await join(Y, "1+0")).ok, true);
      const [, ev] = [await mx, await my];
      const ended = waitFor<any>(Y, "game:ended", 8_000);
      assert.equal((await cmd(Y, "game:join", { ref: ev.gameRef })).ok, true);
      const end = await ended;
      assert.equal(end.abortReason, "no_show");
    }
    await delay(2_050);
    const ack = await join(X, "1+0");
    assert.equal(ack.ok, false);
    assert.equal(ack.code, "rate_limited");
    assert.ok(ack.retryAfterMs > 4 * 60_000 && ack.retryAfterMs <= 5 * 60_000, `retryAfterMs ${ack.retryAfterMs}`);
    const fine = await join(Y, "1+0");
    assert.equal(fine.ok, true, "the member who joined is not limited");
  });

  test("10. a failing insert puts both back; 3 failures → game:error; a 57P01 is retried at once and not counted", async () => {
    const counts = server.metrics.counts;
    const failures = () => [...counts.entries()].filter(([k]) => k.startsWith("ws.queue.create_failures")).reduce((n, [, v]) => n + v, 0);
    const transients = () => [...counts.entries()].filter(([k]) => k.startsWith("ws.queue.create_transient")).reduce((n, [, v]) => n + v, 0);
    const injected = () => Object.assign(new Error("injected failure (test)"), { code: "XX000" });

    // One failure: both go back to the bucket and the next tick pairs them.
    let f0 = failures();
    faults.fail = [injected()];
    const p1 = await matchPair(server, await makeUser("f1a"), await makeUser("f1b"), newRun());
    assert.equal(p1.ma.gameRef, p1.mb.gameRef);
    assert.equal(failures() - f0, 1, "the failed attempt is counted");

    // Three failures: both leave with game:error {code: internal}.
    f0 = failures();
    faults.fail = [injected(), injected(), injected()];
    const run = newRun();
    const a = await makeUser("f3a");
    const b = await makeUser("f3b");
    const A = await open(server.url, a, { e2eRun: run });
    const B = await open(server.url, b, { e2eRun: run });
    const ea = waitFor<any>(A, "game:error", 5_000);
    const eb = waitFor<any>(B, "game:error", 5_000);
    await join(A, "5+3");
    await join(B, "5+3");
    const [errA, errB] = [await ea, await eb];
    assert.deepEqual({ code: errA.code, message: errA.message }, { code: "internal", message: CREATE_FAILED_MESSAGE });
    assert.equal(errB.code, "internal");
    assert.equal(failures() - f0, 3);
    assert.equal(server.booted.handle.queue.entryOf(a.ref), null);
    assert.equal(server.booted.handle.queue.entryOf(b.ref), null);

    // A Neon suspend on the first attempt: retried at once on a fresh connection, matched, not a failure.
    f0 = failures();
    const t0 = transients();
    faults.fail = [Object.assign(new Error("terminating connection due to administrator command"), { code: "57P01" })];
    const p2 = await matchPair(server, await makeUser("t1a"), await makeUser("t1b"), newRun());
    assert.equal(p2.ma.gameRef, p2.mb.gameRef);
    assert.equal(failures() - f0, 0, "a transient error is not a creation failure");
    assert.equal(transients() - t0, 1, "counted as ws.queue.create_transient");
  });

  test("11. no-show: the game ends aborted (no_show) at phaseEndsAt, unrated, with game:ended.abortReason", async () => {
    const a = await makeUser("ns1");
    const b = await makeUser("ns2");
    const { A, B, ma } = await matchPair(server, a, b, newRun());
    const present = ma.you === "w" ? A : B;
    const ended = waitFor<any>(present, "game:ended", 8_000);
    assert.equal((await cmd(present, "game:join", { ref: ma.gameRef })).ok, true);
    const end = await ended;
    assert.equal(end.method, "aborted");
    assert.equal(end.abortedBy, "no_show");
    assert.equal(end.abortReason, "no_show");
    let g = await gameOf(ma.gameRef);
    for (let i = 0; i < 40 && g.status !== "ABORTED"; i++) {
      await delay(100);
      g = await gameOf(ma.gameRef);
    }
    assert.equal(g.status, "ABORTED");
    assert.equal(g.meta.abortedBy, "no_show");
    assert.ok(end.endedAt >= g.meta.notBefore + 3_000, "not before the join deadline (startsAt + 3 s)");
    for (const p of await playersOf(g.id)) assert.equal(p.ratingAfter, null, "no rating change");
    assert.equal(await ratingRow(g.whitePlayerId), null, "no player_ratings row written");
    // §10.2 server event: exactly one queue_no_show for this game, with its pool, and no rating_changed for it.
    const mine = server.telemetry.events.filter((e) => e.event === "queue_no_show" && (e.distinctId === a.ref || e.distinctId === b.ref));
    assert.equal(mine.length, 1, JSON.stringify(mine));
    assert.equal(mine[0]!.props.pool, "blitz");
    assert.equal(server.telemetry.events.some((e) => e.event === "rating_changed" && (e.distinctId === a.ref || e.distinctId === b.ref)), false);
  });

  /** Both join, play 4 plies of a real opening, Black resigns. */
  async function playToResignation(A: ClientSocket, B: ClientSocket, ma: any) {
    const W = ma.you === "w" ? A : B;
    const Bk = ma.you === "w" ? B : A;
    const result = waitFor<any>(W, "game:result", 12_000);
    const phase = waitFor<any>(W, "game:phase", 6_000, (p) => p.phase === "first_move" || p.phase === "playing");
    assert.equal((await cmd(W, "game:join", { ref: ma.gameRef })).ok, true);
    assert.equal((await cmd(Bk, "game:join", { ref: ma.gameRef })).ok, true);
    await phase;
    const line = ["e2e4", "e7e5", "g1f3", "b8c6"];
    for (let i = 0; i < line.length; i++) {
      const ack = await move(i % 2 === 0 ? W : Bk, ma.gameRef, i, line[i]!);
      assert.equal(ack.ok, true, JSON.stringify(ack));
      await delay(40);
    }
    assert.equal((await cmd(Bk, "game:resign", { ref: ma.gameRef })).ok, true);
    return result;
  }

  test("12. a rated game to resignation: ratings in the finish statement, game:result.ratings, the cache; a second finish is a no-op", async () => {
    const a = await makeUser("r1");
    const b = await makeUser("r2");
    const before = await roleCalls("%INSERT INTO player_ratings%");
    const finishesBefore = await roleCalls("%UPDATE game_players p SET%INSERT INTO player_ratings%");
    const { A, B, ma } = await matchPair(server, a, b, newRun());
    const res = await playToResignation(A, B, ma);
    assert.ok(GameResultEvent.safeParse(res).success, "game:result matches the contract");
    assert.ok(res.ratings, "ratings emitted");
    assert.equal(res.ratings.w.pool, "blitz");
    assert.ok(res.ratings.w.delta > 0 && res.ratings.b.delta < 0, "White won");
    assert.equal(res.ratings.w.before, 1500);
    assert.equal(res.ratings.w.provisional, true);
    assert.equal((await roleCalls("%INSERT INTO player_ratings%")) - before, 1, "the rating write rode in ONE statement");
    assert.equal((await roleCalls("%UPDATE game_players p SET%INSERT INTO player_ratings%")) - finishesBefore, 1, "and that statement is the finish");
    const g = await gameOf(ma.gameRef);
    const [pw, pb] = await playersOf(g.id);
    assert.equal(pw.color, "w");
    assert.deepEqual([pw.ratingBefore, pw.ratingAfter, pw.ratingDelta], [res.ratings.w.before, res.ratings.w.after, res.ratings.w.delta]);
    assert.deepEqual([pb.ratingBefore, pb.ratingAfter, pb.ratingDelta], [res.ratings.b.before, res.ratings.b.after, res.ratings.b.delta]);
    const rw = await ratingRow(g.whitePlayerId);
    const rb = await ratingRow(g.blackPlayerId);
    assert.equal(rw.games, 1);
    assert.equal(rb.games, 1);
    assert.equal(Math.round(rw.rating), res.ratings.w.after);
    assert.equal(rw.seedRating, 1500, "the first row's anchor = the default the game started from");
    const white = ma.you === "w" ? a : b;
    const cached = server.booted.handle.ratings.peek(white.ref, "BLITZ");
    assert.ok(cached?.exact && cached.games === 1 && Math.round(cached.rating) === res.ratings.w.after, "the rating cache holds the new value");
    assert.equal(server.telemetry.events.filter((e) => e.event === "rating_changed").length >= 2, true);

    // A second finish of the same game (a retry after a lost response) changes nothing.
    const replay: FinishGameInput = {
      gameId: g.id,
      moves: "e2e4 e7e5 g1f3 b8c6",
      clocksMs: [],
      plyCount: 4,
      fen: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
      whiteTimeMs: 300_000,
      blackTimeMs: 300_000,
      method: "resignation",
      winner: "w",
      pgn: null,
      endedAt: new Date(),
      ratings: {
        pool: "BLITZ",
        w: { userId: g.whitePlayerId, rating: 1700, rd: 100, volatility: 0.06, games: 2, peak: 1700, peakAt: new Date(), seededFrom: null, seedRating: 1500, seedRd: 350, ratingAfter: 1700, ratingDelta: 200 },
        b: { userId: g.blackPlayerId, rating: 1300, rd: 100, volatility: 0.06, games: 2, peak: 1300, peakAt: new Date(), seededFrom: null, seedRating: 1500, seedRd: 350, ratingAfter: 1300, ratingDelta: -200 },
      },
    };
    const again = await finishGame(adminDb() as unknown as SqlClient, replay);
    assert.equal(again.finished, false);
    assert.deepEqual(await ratingRow(g.whitePlayerId), rw, "unchanged");
    assert.deepEqual((await playersOf(g.id))[0], pw, "unchanged");
  });

  test("13. guard failure: a bumped `games` → rated_rows 1 → repairRatings writes consistent values, ratings.guard_retry", async () => {
    const a = await makeUser("g1");
    const b = await makeUser("g2");
    await seedRatings(a.id, { blitz: { rating: 1184, games: 40 } }, 7);
    await seedRatings(b.id, { blitz: { rating: 1210, games: 25 } }, 9);
    const { A, B, ma } = await matchPair(server, a, b, newRun());
    const white = ma.you === "w" ? a : b;
    const black = ma.you === "w" ? b : a;
    const blackBefore = await ratingRow(black.id);
    // A concurrent change of Black's row between creation and finish.
    await adminDb().$executeRaw(Prisma.sql`
      UPDATE player_ratings SET games = games + 1, rating = rating + 12 WHERE "userId" = ${black.id} AND pool = 'BLITZ'`);
    const retries = server.metrics.counts.get("ratings.guard_retry") ?? 0;
    const res = await playToResignation(A, B, ma);
    assert.equal((server.metrics.counts.get("ratings.guard_retry") ?? 0) - retries, 1, "ratings.guard_retry counted");
    assert.ok(res.ratings, "ratings emitted after the repair");
    const rw = await ratingRow(white.id);
    const rb = await ratingRow(black.id);
    assert.equal(rw.games, (white === a ? 7 : 9) + 1, "White was applied by the finish");
    assert.equal(rb.games, blackBefore.games + 2, "Black: the concurrent game + this one");
    assert.equal(Math.round(rb.rating), res.ratings.b.after, "Black's emitted change is the repaired value");
    assert.equal(Math.round(rw.rating), res.ratings.w.after);
    assert.equal(rb.seededFrom, "chesscom", "anchors kept");
    const players = await playersOf((await gameOf(ma.gameRef)).id);
    const pb = players.find((p) => p.userId === black.id)!;
    assert.equal(pb.ratingBefore, Math.round(blackBefore.rating + 12), "ratingBefore = the current row it was computed from");
    assert.equal(pb.ratingAfter - pb.ratingBefore, pb.ratingDelta);
    assert.ok(server.telemetry.events.some((e) => e.event === "ratings_repaired"));
  });

  test("14. a token whose `r` has no pool and a cold cache: exactly one player_ratings read, no SELECT 1; with `r` and a known member: none", async () => {
    const u = await makeUser("cold");
    await seedRatings(u.id, { blitz: { rating: 1333, games: 12 } });
    const reads = () => roleCalls("%FROM users u%LEFT JOIN player_ratings r%");
    const selectOnes = () => roleCalls("SELECT $1");
    const [r0, s0, all0] = [await reads(), await selectOnes(), await roleCalls()];
    const S = await open(server.url, u, { e2eRun: newRun() });
    const ack = await join(S, "5+3");
    assert.equal(ack.ok, true);
    assert.equal(ack.rating.value, 1333, "the row's rating");
    assert.equal((await reads()) - r0, 1, "one player_ratings read");
    assert.equal((await selectOnes()) - s0, 0, "no SELECT 1");
    assert.equal((await roleCalls()) - all0, 1, "nothing else");
    await cmd(S, "queue:leave", {});

    // A member this process knows, with a token carrying `r` for the pool: zero statements.
    const v = await makeUser("warm");
    const V0 = await open(server.url, v, { e2eRun: newRun() });
    await join(V0, "3+2");
    await cmd(V0, "queue:leave", {});
    const all1 = await roleCalls();
    const V = await open(server.url, v, { e2eRun: newRun(), r: { blitz: [1450, 120, 30] } });
    const ack2 = await join(V, "3+2");
    assert.equal(ack2.ok, true);
    assert.equal(ack2.rating.value, 1450, "the newer token's value");
    assert.equal(ack2.rating.provisional, false);
    assert.equal((await roleCalls()) - all1, 0, "no statement while searching");
  });

  test("15. a challenge game (the accept use case's writer) loads both ratings in the same statement on the first game:join", async () => {
    const a = await makeUser("ch1");
    const b = await makeUser("ch2");
    await seedRatings(a.id, { blitz: { rating: 1270, games: 33 } }, 3);
    await seedRatings(b.id, { blitz: { rating: 1190, games: 15 } }, 6);
    // P9's accept use case (@repo/domain/play/acceptChallenge step 6) writes the game with P2's createLiveGame:
    // FRIEND, both sides, IN_PROGRESS, phase WAITING, rated, meta.source "challenge", ratingBefore on both rows.
    const created = await createLiveGame(adminDb(), {
      mode: "FRIEND",
      creatorId: a.id,
      white: { userId: a.id, name: a.name, rating: 1270 },
      black: { userId: b.id, name: b.name, rating: 1190 },
      startingFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      status: "IN_PROGRESS",
      rated: true,
      meta: { v: 1, header: "", prefixSan: [], prefixStartMoveNo: 1, position: null, source: "challenge" },
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const loadsBefore = await roleCalls("%LEFT JOIN LATERAL%FROM player_ratings r%");
    const A = await open(server.url, a, { e2eRun: newRun() });
    const B = await open(server.url, b, { e2eRun: newRun() });
    const stmts0 = await roleStatements();
    const ja = await cmd(A, "game:join", { ref: created.ref });
    assert.equal(ja.ok, true);
    // Every read of this game or of a rating by the socket's role during the join: exactly the one load. Statements of
    // other sessions still on this server (earlier tests' timers) touch neither this game's row nor player_ratings in a
    // read, and they are printed if they ever do (verify-2 tests-quality N4).
    const ran = statementDiff(stmts0, await roleStatements());
    const reads = ran.filter((r) => !/^\s*(INSERT|UPDATE|DELETE)/i.test(r.query) && /player_ratings|FROM\s+"?games"?\b/i.test(r.query));
    assert.equal(reads.reduce((n, r) => n + r.calls, 0), 1, `one statement: the game row with both ratings; ran: ${JSON.stringify(ran)}`);
    assert.equal((await roleCalls("%LEFT JOIN LATERAL%FROM player_ratings r%")) - loadsBefore, 1);
    assert.match(ja.state.header.right, /· rated$/);
    assert.equal(ja.state.players.w.rating, 1270);
    assert.equal(ja.state.players.w.provisional, true, "3 games: provisional");
    assert.ok(ja.state.stakes && ja.state.stakes.win > 0);
    const jb = await cmd(B, "game:join", { ref: created.ref });
    assert.equal(jb.ok, true);
    assert.equal(jb.state.players.b.provisional, false, "6 games");
    assert.equal((await roleCalls("%LEFT JOIN LATERAL%FROM player_ratings r%")) - loadsBefore, 1, "the second join loads nothing");
    const session = server.booted.handle.registry.get(created.ref)!;
    assert.equal(session.ids.rating?.w.exact, true, "exact rows from the lateral");
    assert.equal(session.ids.rating?.w.pre.games, 3);
  });

  test("18. regression: seed-after-identity: a seed row written after the identity read is never overwritten", async () => {
    const a = await makeUser("sd1");
    const b = await makeUser("sd2");
    // a searched once (identity read: no rows, cached), then linked Chess.com: the seed row 1900 appears.
    const S = await open(server.url, a, { e2eRun: `${newRun()}warm` });
    assert.equal((await join(S, "5+3")).ok, true);
    await cmd(S, "queue:leave", {});
    S.close();
    await seedRatings(a.id, { blitz: { rating: 1900, games: 300 } });
    const seed = await ratingRow(a.id);
    assert.equal(seed.games, 0);
    // Within IDENTITY_RECHECK_MS the cache still says "no row": the game is rated from 1500, but the finish must not
    // replace the seed row; the guard rejects it and repairRatings recomputes a's side from the seed.
    const retries = server.metrics.counts.get("ratings.guard_retry") ?? 0;
    const { A, B, ma } = await matchPair(server, a, b, newRun());
    const res = await playToResignation(A, B, ma);
    const aSide = ma.you as "w" | "b";
    assert.equal((server.metrics.counts.get("ratings.guard_retry") ?? 0) - retries, 1, "the guard rejected the stale side");
    const row = await ratingRow(a.id);
    assert.equal(row.games, 1);
    assert.equal(row.seedRating, seed.seedRating, "the seed anchors are kept");
    assert.equal(row.seededFrom, "chesscom");
    assert.equal(res.ratings[aSide].before, Math.round(seed.rating), "the emitted change starts from the seed, not from 1500");
    assert.equal(Math.round(row.rating), res.ratings[aSide].after);
    const players = await playersOf((await gameOf(ma.gameRef)).id);
    const pa = players.find((p) => p.userId === a.id)!;
    assert.equal(pa.ratingBefore, Math.round(seed.rating));
    assert.equal(pa.ratingAfter - pa.ratingBefore, pa.ratingDelta);
  });

  test("19. regression: seed-after-identity: once the read is IDENTITY_RECHECK_MS old, the next search pairs from the seed row", async () => {
    const u = await makeUser("sd3");
    const S = await open(server.url, u, { e2eRun: newRun() });
    const first = await join(S, "5+3");
    assert.equal(first.rating.value, 1500);
    await cmd(S, "queue:leave", {});
    await seedRatings(u.id, { blitz: { rating: 1900, games: 300 } });
    const seed = await ratingRow(u.id);
    await delay(QUEUE_CONFIG_FAST.IDENTITY_RECHECK_MS + 100);
    const again = await join(S, "5+3");
    assert.equal(again.rating.value, Math.round(seed.rating), "re-read: the seed row, not the cached default");
    await cmd(S, "queue:leave", {});
  });

  test("20. recent opponents (plan 8.2.1): after a game the same pair is not re-paired before both widened", async () => {
    const a = await makeUser("rp1");
    const b = await makeUser("rp2");
    // Established players (RD 50, 300 games): one game moves them a few points, so after it they are still well inside
    // each other's tight range and, without the rule, would pair on the join's own tick (verify-2 tests-quality N1).
    await establishedRating(a.id, "BLITZ", 1500, 50, 300);
    await establishedRating(b.id, "BLITZ", 1500, 50, 300);
    const { A, B, ma } = await matchPair(server, a, b, newRun());
    await playToResignation(A, B, ma);
    await delay(300);
    // Both search again at once, alone in a fresh namespace: they are each other's only candidate.
    const run = newRun();
    const A2 = await open(server.url, a, { e2eRun: run });
    const B2 = await open(server.url, b, { e2eRun: run });
    const m2 = waitFor<any>(A2, "queue:matched", 8_000);
    const ja = await join(A2, "5+3");
    const jb = await join(B2, "5+3");
    assert.equal(ja.ok && jb.ok, true);
    // The precondition the rule is tested against: each is inside the other's TIGHT range right away.
    assert.ok(Math.abs(ja.rating.value - jb.rating.value) <= 30, `a few points apart: ${ja.rating.value} vs ${jb.rating.value}`);
    assert.ok(jb.rating.value >= ja.range.min && jb.rating.value <= ja.range.max, `B in A's range: ${JSON.stringify(ja.range)}`);
    assert.ok(ja.rating.value >= jb.range.min && ja.rating.value <= jb.range.max, `A in B's range: ${JSON.stringify(jb.range)}`);
    assert.ok(Date.now() < ja.widenAt, "not widened yet");
    const t0 = Date.now();
    const matched = await m2;
    const waited = Date.now() - t0;
    // Fast profile: WIDEN_AT_MS 2 s, RECENT_OPPONENT_MS 6 s. Without the rule they pair on the join's own tick (< 0.3 s).
    assert.ok(waited >= 1_500, `paired after ${waited} ms: the recent-opponent rule did not hold them apart`);
    assert.notEqual(matched.gameRef, ma.gameRef);
  });

  /** A rated friend game of `creator` vs `friend`, as the accept use case writes it (P2's createLiveGame). */
  async function friendGame(creator: User, friend: User, opts: { rated?: boolean; db?: SqlClient } = {}): Promise<{ ref: string }> {
    return createLiveGame(opts.db ?? adminDb(), {
      mode: "FRIEND",
      creatorId: creator.id,
      white: { userId: creator.id, name: creator.name, rating: 1500 },
      black: { userId: friend.id, name: friend.name, rating: 1500 },
      startingFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      status: "IN_PROGRESS",
      rated: opts.rated ?? true,
      meta: { v: 1, header: "", prefixSan: [], prefixStartMoveNo: 1, position: null, source: "challenge" },
      expiresAt: new Date(Date.now() + 86_400_000),
    });
  }

  async function liveGamesOf(u: User): Promise<string[]> {
    const rows = await adminDb().$queryRaw<{ ref: string }[]>(Prisma.sql`
      SELECT "referenceId" AS ref FROM games
       WHERE status = 'IN_PROGRESS' AND ("whitePlayerId" = ${u.id} OR "blackPlayerId" = ${u.id})`);
    return rows.map((r) => r.ref);
  }

  test("21. regression: a searching member whose friend game starts (the friend joins it) leaves the queue, never a second live game", async () => {
    const q = server.booted.handle.queue;
    const run = newRun();
    const a = await makeUser("tl1");
    const friend = await makeUser("tl2");
    const b = await makeUser("tl3");
    const A = await open(server.url, a, { e2eRun: run });
    assert.equal((await join(A, "5+3")).ok, true);
    const ended = waitFor<any>(A, "game:error", 5_000);
    // A's challenge is accepted meanwhile; the friend's tab opens the game (the first game:join loads the session).
    const created = await friendGame(a, friend);
    const F = await open(server.url, friend, { e2eRun: newRun() });
    assert.equal((await cmd(F, "game:join", { ref: created.ref })).ok, true);
    assert.deepEqual(await ended, { ref: created.ref, code: "already_in_game", message: IN_GAME_MESSAGE });
    assert.equal(q.entryOf(a.ref), null, "A's search ended");
    // The next member who searches in A's pool is not paired with A.
    const B = await open(server.url, b, { e2eRun: run });
    let matched = false;
    B.on("queue:matched", () => (matched = true));
    assert.equal((await join(B, "5+3")).ok, true);
    await delay(800);
    assert.equal(matched, false);
    assert.deepEqual(await liveGamesOf(a), [created.ref], "one live game");
    await cmd(B, "queue:leave", {});
  });

  test("23. the pair cap (plan 8.5 rule 5): the 4th match of a pair in 24 h is casual and says why (verify-2 UI #6)", async () => {
    const a = await makeUser("pc1");
    const b = await makeUser("pc2");
    // Established (RD 50): three games keep them inside each other's range (new members would drift ±160 a game).
    await establishedRating(a.id, "BLITZ", 1500, 50, 300);
    await establishedRating(b.id, "BLITZ", 1500, 50, 300);
    for (let i = 0; i < 3; i++) {
      // Each search after a game waits for the recent-opponent rule (both widened, fast profile 2 s).
      const { A, B, ma } = await matchPair(server, a, b, newRun());
      assert.equal(ma.rated, true, `game ${i + 1} is rated`);
      await playToResignation(A, B, ma);
      await delay(300);
    }
    const { ma, mb } = await (async () => {
      const run = newRun();
      const A = await open(server.url, a, { e2eRun: run });
      const B = await open(server.url, b, { e2eRun: run });
      const pa = waitFor<any>(A, "queue:matched", 8_000);
      const pb = waitFor<any>(B, "queue:matched", 8_000);
      assert.equal((await join(A, "5+3")).ok && (await join(B, "5+3")).ok, true);
      return { ma: await pa, mb: await pb };
    })();
    assert.ok(QueueMatchedEvent.safeParse(ma).success);
    assert.deepEqual([ma.rated, ma.pairCap, mb.rated, mb.pairCap], [false, true, false, true]);
    assert.equal((await gameOf(ma.gameRef)).rated, false, "the row is casual");
  });

  test("22. regression (FIX-3): a friend game that is only in the database (nobody opened it) blocks the pairing: createMatchedGame refuses \"busy\"", async () => {
    const q = server.booted.handle.queue;
    const run = newRun();
    const a = await makeUser("tp1");
    const friend = await makeUser("tp2");
    const b = await makeUser("tp3");
    const A = await open(server.url, a, { e2eRun: run });
    assert.equal((await join(A, "5+3")).ok, true);
    // The accept use case committed the game; no socket has loaded it, so this process knows nothing of it.
    const created = await friendGame(a, friend);
    assert.equal(server.booted.handle.registry.get(created.ref), undefined, "not in memory");
    assert.ok(q.entryOf(a.ref), "no hook ran: A still searches");
    const ended = waitFor<any>(A, "game:error", 5_000);
    const B = await open(server.url, b, { e2eRun: run });
    let matched = false;
    B.on("queue:matched", () => (matched = true));
    A.on("queue:matched", () => (matched = true));
    assert.equal((await join(B, "5+3")).ok, true);
    assert.deepEqual(await ended, { ref: created.ref, code: "already_in_game", message: IN_GAME_MESSAGE });
    assert.equal(q.entryOf(a.ref), null);
    const eb = q.entryOf(b.ref);
    assert.ok(eb && !eb.pairing, "B keeps searching");
    await delay(300);
    assert.equal(matched, false);
    assert.deepEqual(await liveGamesOf(a), [created.ref], "one live game");
    assert.deepEqual(await liveGamesOf(b), [], "nothing written for B");
    assert.ok((server.metrics.counts.get("ws.queue.create_refused{reason=busy}") ?? 0) >= 1, "refused busy");
    await cmd(B, "queue:leave", {});
  });

  test("22b. FIX-3: any session start in this process (here a load without game:join) ends both players' searches at once", async () => {
    const q = server.booted.handle.queue;
    const run = newRun();
    const a = await makeUser("ts1");
    const friend = await makeUser("ts2");
    const A = await open(server.url, a, { e2eRun: run });
    assert.equal((await join(A, "5+3")).ok, true);
    // The friend searches too, in another namespace (so the two never pair with each other).
    const F = await open(server.url, friend, { e2eRun: newRun() });
    assert.equal((await join(F, "5+3")).ok, true);
    const endedF = waitFor<any>(F, "game:error", 5_000);
    const endedA = waitFor<any>(A, "game:error", 5_000);
    const created = await friendGame(a, friend);
    const opened = await server.booted.handle.registry.open(created.ref);
    assert.equal(opened.ok, true);
    assert.deepEqual(await endedA, { ref: created.ref, code: "already_in_game", message: IN_GAME_MESSAGE });
    assert.deepEqual(await endedF, { ref: created.ref, code: "already_in_game", message: IN_GAME_MESSAGE });
    assert.equal(q.entryOf(a.ref), null, "A's search ended on the load itself");
    assert.equal(q.entryOf(friend.ref), null, "the friend's search ended too");
    assert.deepEqual(await liveGamesOf(a), [created.ref]);
  });

  test("24. FIX-3: a CASUAL friend game blocks too: join → already_in_game, and a searching member is dropped when it starts", async () => {
    const q = server.booted.handle.queue;
    const run = newRun();
    const a = await makeUser("cf1");
    const friend = await makeUser("cf2");
    const b = await makeUser("cf3");
    const A = await open(server.url, a, { e2eRun: run });
    assert.equal((await join(A, "5+3")).ok, true);
    const ended = waitFor<any>(A, "game:error", 5_000);
    const created = await friendGame(a, friend, { rated: false });
    const F = await open(server.url, friend, { e2eRun: newRun() });
    assert.equal((await cmd(F, "game:join", { ref: created.ref })).ok, true);
    assert.deepEqual(await ended, { ref: created.ref, code: "already_in_game", message: IN_GAME_MESSAGE });
    assert.equal(q.entryOf(a.ref), null);
    await delay(2_050); // the per-user join window
    const again = await join(A, "5+3");
    assert.deepEqual({ ok: again.ok, code: again.code, gameRef: again.gameRef }, { ok: false, code: "already_in_game", gameRef: created.ref });
    // B searching alone in A's namespace is never paired with A.
    const B = await open(server.url, b, { e2eRun: run });
    let matched = false;
    B.on("queue:matched", () => (matched = true));
    assert.equal((await join(B, "5+3")).ok, true);
    await delay(800);
    assert.equal(matched, false);
    assert.deepEqual(await liveGamesOf(a), [created.ref], "one live game");
    await cmd(B, "queue:leave", {});
  });

  test("25. FIX-3: an accept in flight holds the members' live-game locks: the pairing inserts nothing (\"locked\"), then refuses \"busy\" once it commits", async () => {
    const q = server.booted.handle.queue;
    const run = newRun();
    const a = await makeUser("lk1");
    const friend = await makeUser("lk2");
    const b = await makeUser("lk3");
    const A = await open(server.url, a, { e2eRun: run });
    assert.equal((await join(A, "5+3")).ok, true);
    let matched = false;
    A.on("queue:matched", () => (matched = true));
    const ended = waitFor<any>(A, "game:error", 8_000);
    let releaseTx!: () => void;
    const hold = new Promise<void>((r) => (releaseTx = r));
    let lockedNow!: () => void;
    const locked = new Promise<void>((r) => (lockedNow = r));
    // The accept use case's order: the locks (liveGameLockSql), the checks, createLiveGame; held open while B searches.
    const accept = adminDb().$transaction(
      async (tx) => {
        await tx.$executeRaw(liveGameLockSql([a.id, friend.id]));
        const g = await friendGame(a, friend, { db: tx as unknown as SqlClient });
        lockedNow();
        await hold;
        return g;
      },
      { maxWait: 5_000, timeout: 15_000 },
    );
    await locked;
    const B = await open(server.url, b, { e2eRun: run });
    B.on("queue:matched", () => (matched = true));
    assert.equal((await join(B, "5+3")).ok, true);
    // Several ticks while the accept holds the locks: every attempt is refused "locked", nothing is written.
    const locked0 = server.metrics.counts.get("ws.queue.create_refused{reason=locked}") ?? 0;
    await until(() => (server.metrics.counts.get("ws.queue.create_refused{reason=locked}") ?? 0) > locked0, 4_000, "a locked refusal");
    await delay(1_200);
    assert.equal(matched, false, "never paired while the friend game is being created");
    assert.deepEqual(await liveGamesOf(b), [], "nothing written for B");
    assert.ok(q.entryOf(a.ref) && q.entryOf(b.ref), "both still search while the accept is in flight");
    releaseTx();
    const created = await accept;
    assert.deepEqual(await ended, { ref: created.ref, code: "already_in_game", message: IN_GAME_MESSAGE });
    await delay(300);
    assert.equal(matched, false);
    assert.equal(q.entryOf(a.ref), null);
    assert.ok(q.entryOf(b.ref), "B keeps searching");
    assert.deepEqual(await liveGamesOf(a), [created.ref], "one live game");
    assert.deepEqual(await liveGamesOf(b), []);
    await cmd(B, "queue:leave", {});
  });

});

/**
 * regression: orphan-matched-game (verify-1 correctness #1). A creation statement that outlives CREATE_BUDGET_MS cannot
 * be cancelled and may still commit. Here the budget is 2.5 s (below the fast profile's 12 s search timeout, so the pair is
 * still searching when the budget fires; in production the budget is 8 s and the timeout 120 s).
 */
describe("queue: creation outcome unknown (Postgres)", { skip: DB_SKIP }, () => {
  const BUDGET_MS = 2_500;
  let server: DbServer;
  const faults: Faults = { fail: [], steps: [] };
  before(async () => {
    server = await startDbServer({
      sql: withFaults(socketDb(), faults),
      timing: testTiming({}, { checkpointMaxAgeMs: 300, queue: { ...QUEUE_CONFIG_FAST, CREATE_BUDGET_MS: BUDGET_MS } }),
    });
  });
  afterEach(() => {
    faults.fail = [];
    faults.steps = [];
    closeAllClients();
  });
  after(async () => {
    await server.close();
  });

  test("1. regression: orphan-matched-game: an insert that commits after its budget is adopted by the same-ref retry", async () => {
    const a = await makeUser("od1");
    const b = await makeUser("od2");
    // The real statement runs (and commits) now; its response arrives after CREATE_BUDGET_MS.
    faults.steps = [BUDGET_MS + 700];
    const run = newRun();
    const A = await open(server.url, a, { e2eRun: run });
    const B = await open(server.url, b, { e2eRun: run });
    const ma = waitFor<any>(A, "queue:matched", 10_000);
    const mb = waitFor<any>(B, "queue:matched", 10_000);
    assert.equal((await join(A, "5+3")).ok, true);
    assert.equal((await join(B, "5+3")).ok, true);
    const [eA, eB] = [await ma, await mb];
    assert.equal(eA.gameRef, eB.gameRef);
    await delay(1_200); // the late response has arrived by now
    const rows = await gamesOfPair(a, b);
    assert.equal(rows.length, 1, `one game for the pair, not an orphan plus a second one: ${JSON.stringify(rows.map((r) => r.ref))}`);
    assert.equal(rows[0].ref, eA.gameRef, "the retry used the first attempt's ref and read its row back");
    assert.equal(rows[0].status, "IN_PROGRESS", "the adopted game is not aborted by the late response");
    assert.ok(server.booted.handle.registry.get(eA.gameRef), "the game is in the registry (its no_show timer is armed)");
    assert.equal((await cmd(A, "game:join", { ref: eA.gameRef })).ok, true);
  });

  test("2. regression: orphan-matched-game: a pair given up while its first insert is in doubt leaves no live game behind", async () => {
    const a = await makeUser("og1");
    const b = await makeUser("og2");
    const injected = () => Object.assign(new Error("injected failure (test)"), { code: "XX000" });
    // Attempt 1 commits but answers after the budget; attempts 2 and 3 fail: the pair is given up (game:error) before
    // the late response arrives, and that game is aborted when it does.
    faults.steps = [BUDGET_MS + 700, injected(), injected()];
    const run = newRun();
    const A = await open(server.url, a, { e2eRun: run });
    const B = await open(server.url, b, { e2eRun: run });
    const ea = waitFor<any>(A, "game:error", 10_000);
    assert.equal((await join(A, "5+3")).ok, true);
    assert.equal((await join(B, "5+3")).ok, true);
    assert.equal((await ea).code, "internal");
    let rows = await gamesOfPair(a, b);
    for (let i = 0; i < 40 && !(rows.length === 1 && rows[0].status === "ABORTED"); i++) {
      await delay(100);
      rows = await gamesOfPair(a, b);
    }
    assert.equal(rows.length, 1, JSON.stringify(rows.map((r) => [r.ref, r.status])));
    assert.equal(rows[0].status, "ABORTED", "the game nobody was told about does not stay IN_PROGRESS");
    assert.equal(rows[0].meta.abortedBy, "stale");
    assert.equal((server.metrics.counts.get("ws.queue.orphan_aborted") ?? 0) >= 1, true);
    // Neither member is blocked: a new search pairs them into a fresh game.
    const again = await matchPair(server, a, b, newRun());
    assert.notEqual(again.ma.gameRef, rows[0].ref);
  });

});

/**
 * The Online "Legend Position" start (plan 8.2.2, 8.3, 8.6 "Position handicap"; verify-1 plan M2): the generated
 * LEGEND_POOL is empty on the local catalogue (2 of 5 positions within ±150 cp), so this server gets a pool built from the
 * REAL practice positions of the database (seed:content: Topalov–Shirov, Kasparov–Topalov, Byrne–Fischer) with their
 * real Stockfish 18 depth-24 evaluations from the generator run (WP-C, logs/wp-c/legend-pool.log: −74, −26, −195 cp).
 * Today's position of the day is placed on Topalov–Shirov (−74 cp: rated, a non-zero handicap).
 */
describe("queue: legend start (Postgres, a pool from real rows)", { skip: DB_SKIP }, () => {
  let server: DbServer;
  let pool: LegendPoolEntry[] = [];
  let today: LegendPoolEntry;
  before(async () => {
    const rows = await adminDb().$queryRaw<{ slug: string; fen: string; white: string; black: string; event: string | null; side: string }[]>(Prisma.sql`
      SELECT p."referenceId" AS slug, p.fen, p."whitePlayerName" AS white, p."blackPlayerName" AS black,
             p."tournamentName" AS event, p."sideToMove" AS side
        FROM chess_positions p
       WHERE p."isActive" AND (p."whitePlayerId" IS NOT NULL OR p."blackPlayerId" IS NOT NULL)
         AND p."whitePlayerName" IN ('Veselin Topalov', 'Garry Kasparov', 'Donald Byrne')`);
    const evals: Record<string, number> = { "Veselin Topalov": -74, "Garry Kasparov": -26, "Donald Byrne": -195 };
    const entry = (r: (typeof rows)[number]): LegendPoolEntry => ({
      slug: r.slug,
      fen: r.fen,
      name: `${r.white.split(" ").pop()} vs ${r.black.split(" ").pop()}`,
      event: r.event,
      year: null,
      sideToMove: r.side === "black" ? "b" : "w",
      afterLabel: null,
      startPly: 0,
      header: `${r.white} – ${r.black}`,
      prefixSan: [],
      prefixStartMoveNo: 1,
      legendSide: null,
      balanceCp: evals[r.white]!,
    });
    assert.equal(rows.length, 3, "the seed:content practice positions are loaded (bin/db-setup.sh)");
    const ts = entry(rows.find((r) => r.white === "Veselin Topalov")!);
    const others = rows.filter((r) => r.white !== "Veselin Topalov").map(entry);
    const at = positionOfTheDay(Date.now(), [0, 1, 2]);
    pool = [...others];
    pool.splice(at, 0, ts);
    today = positionOfTheDay(Date.now(), pool);
    assert.equal(today.slug, ts.slug);
    server = await startDbServer({ legendPool: pool });
  });
  afterEach(() => closeAllClients());
  after(async () => {
    await server.close();
  });

  test("bucket of the day, the 30 s study from notBefore, the join preview, and the handicap in the rated finish", async () => {
    const a = await makeUser("lg1");
    const b = await makeUser("lg2");
    const run = newRun();
    const A = await open(server.url, a, { e2eRun: run });
    const B = await open(server.url, b, { e2eRun: run });
    const ma = waitFor<any>(A, "queue:matched", 6_000);
    const ja = await join(A, "5+3", { position: "legend" });
    const jb = await join(B, "5+3", { position: "legend" });
    assert.ok(QueueJoinOk.safeParse(ja).success, JSON.stringify(ja));
    assert.match(ja.poolKey, new RegExp(`legend:${today.slug}$`), "the bucket of the position of the day");
    assert.equal(jb.poolKey, ja.poolKey);
    assert.equal(ja.studySeconds, 30);
    assert.equal(ja.preview.slug, today.slug);
    assert.equal(ja.preview.fen, today.fen);
    assert.equal(ja.preview.sideToMove, "b");
    const m = await ma;
    assert.equal(m.rated, true, "|balanceCp| 74 ≤ 150: rated");
    const g = await gameOf(m.gameRef);
    assert.equal(g.status, "IN_PROGRESS");
    assert.equal(g.meta.source, "queue");
    assert.equal(g.meta.notBefore, m.startsAt, "the study starts at notBefore");
    const fen = await adminDb().$queryRaw<{ startingFen: string; studySeconds: number; startPly: number }[]>(
      Prisma.sql`SELECT "startingFen", "studySeconds", "startPly" FROM games WHERE "referenceId" = ${m.gameRef}`,
    );
    const ply0 = fen[0]!.startPly;
    assert.equal(ply0, 93, "move 47, Black to move");
    assert.equal(fen[0]!.startingFen, today.fen);
    assert.equal(fen[0]!.studySeconds, 30);

    const W = m.you === "w" ? A : B;
    const Bk = m.you === "w" ? B : A;
    const study = waitFor<any>(W, "game:phase", 8_000, (p) => p.phase === "study");
    assert.equal((await cmd(W, "game:join", { ref: m.gameRef })).ok, true);
    assert.equal((await cmd(Bk, "game:join", { ref: m.gameRef })).ok, true);
    const st = await study;
    // The stored 30 s study, scaled by the fast profile (studyScale 0.1 → 3 s), counted from notBefore (= startsAt).
    const span = st.study.endsAt - m.startsAt;
    assert.ok(span >= 2_900 && span <= 3_100, `a 30 s study (× 0.1) from notBefore: ${span}`);
    const first = waitFor<any>(W, "game:phase", 8_000, (p) => p.phase === "first_move");
    await cmd(W, "study:ready", { ref: m.gameRef });
    await cmd(Bk, "study:ready", { ref: m.gameRef });
    await first;
    const result = waitFor<any>(W, "game:result", 12_000);
    // Black to move (Topalov–Shirov, move 47): …Be4, Bd4, then Black resigns.
    const m1 = await move(Bk, m.gameRef, ply0, "f5e4");
    assert.equal(m1.ok, true, JSON.stringify(m1));
    await delay(40);
    const m2 = await move(W, m.gameRef, ply0 + 1, "c3d4");
    assert.equal(m2.ok, true, JSON.stringify(m2));
    assert.equal((await cmd(Bk, "game:resign", { ref: m.gameRef })).ok, true);
    const res = await result;
    assert.ok(res.ratings, "rated");
    const pre = { rating: 1500, rd: 350, vol: 0.06, games: 0, peak: null };
    const edge = edgeEloForWhite(today.balanceCp);
    assert.notEqual(edge, 0);
    const want = updateBothAfterGame(pre, pre, 1, edge);
    const flat = updateBothAfterGame(pre, pre, 1, 0);
    assert.deepEqual([res.ratings.w.after, res.ratings.b.after], [want.w.after, want.b.after], "the finish used the position's edge");
    assert.notDeepEqual([want.w.after, want.b.after], [flat.w.after, flat.b.after], "(and the edge changes the result)");
    const [pw, pb] = await playersOf(g.id);
    assert.deepEqual([pw.ratingAfter, pb.ratingAfter], [want.w.after, want.b.after]);
  });
});

describe("RATINGS_APPLY=off (plan 7.9, 14.3)", { skip: DB_SKIP }, () => {
  let off: DbServer;
  before(async () => {
    off = await startDbServer({ env: { RATINGS_APPLY: "off" } });
  });
  afterEach(() => closeAllClients());
  after(async () => {
    await off.close();
    await disconnectAdmin();
  });

  test("a rated game finishes without the fragment: game:result.ratings null, no player_ratings row, no ratingAfter", async () => {
    const a = await makeUser("off1");
    const b = await makeUser("off2");
    const run = newRun();
    const A = await open(off.url, a, { e2eRun: run });
    const B = await open(off.url, b, { e2eRun: run });
    const ma = waitFor<any>(A, "queue:matched", 5_000);
    await join(A, "1+0");
    await join(B, "1+0");
    const m = await ma;
    assert.equal(m.rated, true, "the game is still rated (the recompute tool applies it later)");
    const W = m.you === "w" ? A : B;
    const Bk = m.you === "w" ? B : A;
    const result = waitFor<any>(W, "game:result", 12_000);
    const phase = waitFor<any>(W, "game:phase", 6_000, (p) => p.phase === "first_move");
    await cmd(W, "game:join", { ref: m.gameRef });
    await cmd(Bk, "game:join", { ref: m.gameRef });
    await phase;
    for (const [i, uci] of ["e2e4", "c7c5", "g1f3", "d7d6"].entries()) assert.equal((await move(i % 2 === 0 ? W : Bk, m.gameRef, i, uci)).ok, true);
    await cmd(W, "game:resign", { ref: m.gameRef });
    const res = await result;
    assert.equal(res.ratings, null);
    const g = await gameOf(m.gameRef);
    assert.equal(g.status, "COMPLETED");
    assert.equal(await ratingRow(g.whitePlayerId, "BULLET"), null);
    for (const p of await playersOf(g.id)) assert.equal(p.ratingAfter, null);
  });
});

/**
 * FIX-3: the web's `challenge:accepted` (POST /internal/emit to the creator's user room) ends the creator's search at
 * once, before anyone opens the friend game.
 */
describe("queue: a friend game accepted on the web ends the creator's search (Postgres, /internal/emit)", { skip: DB_SKIP }, () => {
  const k = () => randomBytes(32).toString("base64");
  const RING = `web:${k()},ops:${k()},wk:${k()}`;
  let server: DbServer;
  before(async () => {
    server = await startDbServer({ env: { INTERNAL_API_SECRET: RING } });
  });
  afterEach(() => closeAllClients());
  after(async () => {
    await server.close();
    await disconnectAdmin();
  });

  test("26. challenge:accepted to a searching creator: game:error already_in_game with the game, the entry is gone", async () => {
    const q = server.booted.handle.queue;
    const a = await makeUser("ea1");
    const friend = await makeUser("ea2");
    const A = await open(server.url, a, { e2eRun: newRun() });
    assert.equal((await join(A, "5+3")).ok, true);
    const ended = waitFor<any>(A, "game:error", 5_000);
    const toast = waitFor<any>(A, "challenge:accepted", 5_000);
    const created = await createLiveGame(adminDb(), {
      mode: "FRIEND",
      creatorId: a.id,
      white: { userId: a.id, name: a.name, rating: 1500 },
      black: { userId: friend.id, name: friend.name, rating: 1500 },
      startingFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      status: "IN_PROGRESS",
      rated: false,
      meta: { v: 1, header: "", prefixSan: [], prefixStartMoveNo: 1, position: null, source: "challenge" },
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const body = {
      v: 1,
      targets: [{ userRef: a.ref }],
      event: "challenge:accepted",
      data: { v: 1, code: "7K3M9QXZ", gameRef: created.ref, by: { displayName: friend.name } },
    };
    const raw = JSON.stringify(body);
    const headers = signInternal({ keys: parseKeyRing(RING), method: "POST", path: "/internal/emit", body: raw, nowMs: Date.now(), kid: "web" });
    const res = await fetch(`${server.url}/internal/emit`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: raw });
    assert.equal(res.status, 202, await res.text());
    assert.equal((await toast).gameRef, created.ref, "the creator's toast still goes out");
    assert.deepEqual(await ended, { ref: created.ref, code: "already_in_game", message: IN_GAME_MESSAGE });
    assert.equal(q.entryOf(a.ref), null);
    assert.equal(server.booted.handle.registry.get(created.ref), undefined, "no database read: the game is not loaded");
  });
});
