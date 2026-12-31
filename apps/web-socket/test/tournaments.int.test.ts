/* eslint-disable @typescript-eslint/no-explicit-any -- acks and events are checked by assertions, not by types */
// Socket arena integration (phase-12 plan §12.2 "Socket integration"): the production composition (src/boot.ts) with
// TOURNAMENT_ENGINE=on in-process on a random port, socket.io clients, a local Postgres (the socket's own client runs as
// replay_realtime when TEST_REALTIME_DATABASE_URL is set), and a stub HTTP server for the web's INT-9/10/11 that
// verifies the socket's `ws` signature and runs the same @repo/domain use cases the web's routes run on the same database
// (INT-10 `createPairings` → `toLiveGameWire`, INT-11b `finalizeTournament`; the participants join through
// `joinTournament`). Nothing is mocked inside the socket: the pairer's INT-10 call, the session build from the wire record, the
// finish statement with the scoring clause, the standings mirror (loaded with the real participant read) and the room
// and user-room events are the real ones.
//
//   watch          the ack shape (version, live count, top board, me)
//   pairing        two searchers → `tournament:paired` on their OWN user rooms only (AS F-24), `game_started` to the room
//   finish         one `standings_delta` with server ranks, `game:result.tournament`, game_players points; the top board
//                  throttled to ≤ 1 per second while the game is played
//   refusals       a token with ent = 0 → `not_member` + reason
//   Neon suspend   the socket's connections terminated mid-arena → the next finish retries once and scores once
//   drain          409 `{ activeTournaments }` during a live arena; `force` drains
//   restart        the server dies mid-search → the clients reconnect, search again and pair on the new process
// Skipped unless TEST_DATABASE_URL is set; a local Postgres only (it writes and deletes the rows it creates).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import { after, before, describe, test } from "node:test";
import { ReplayGuard, parseKeyRing, signInternal, verifyInternal } from "@repo/contracts/internal/auth";
import { LiveGameRecordWire, ScheduleData, type ScheduleItem } from "@repo/contracts/internal/tournaments";
import { TournamentStandingsDeltaEvent, TournamentTopBoardEvent, TournamentWatchOk } from "@repo/contracts/socket/tournament";
import { GameResultTournament } from "@repo/contracts/socket/game";
import { Prisma } from "@repo/db";
import { liveGameRecordFromWire } from "@repo/db/tournaments";
import { joinTournament, type TransactionRunner } from "@repo/domain/tournaments/join";
import { finalizeTournament } from "@repo/domain/tournaments/lifecycle";
import { createPairings, toLiveGameWire } from "@repo/domain/tournaments/pairing";
import { bootServer, type BootedServer } from "../src/boot";
import { staticLoopLag } from "../src/obs/metrics";
import { FIND_MATCH_USER_WINDOW_MS } from "../src/tournaments/TournamentRuntime";
import { SILENT_LOGGER, createMemoryMetrics } from "../src/ports";
import { DB_SKIP, adminDb, disconnectAdmin, makeUser, newJournalDir, socketDb, terminateBackends, type CountedDb } from "./db";
import { INITIAL_FEN, closeAllClients, cmd, connect, delay, move, recordEvents, ref, testEnv, testTiming, until, waitFor, type User } from "./helpers";

const WS_KEY = randomBytes(32).toString("base64");
const WEB_KEY = randomBytes(32).toString("base64");
const OPS_KEY = randomBytes(32).toString("base64");
/** The socket's ring: it signs INT-9/10/11 with `ws`; `web` signs WS-7 and emits, `ops` the drain. */
const RING = `ws:${WS_KEY},web:${WEB_KEY},ops:${OPS_KEY}`;
const R = { blitz: [1184, 80, 12] as [number, number, number] };
const SIX = ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6"];

interface StubCall {
  method: string;
  path: string;
  kid: string;
  body: any;
}

/** The web's internal tournament routes on the same database (see the header). */
class StubWeb {
  readonly calls: StubCall[] = [];
  item!: ScheduleItem;
  private server: HttpServer | null = null;
  private readonly replay = new ReplayGuard();
  url = "";

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => void this.handle(req.method ?? "GET", req.url ?? "/", req.headers, Buffer.concat(chunks), res));
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  count(path: RegExp): number {
    return this.calls.filter((c) => path.test(c.path)).length;
  }

  private async handle(method: string, url: string, headers: any, raw: Buffer, res: any): Promise<void> {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const verified = verifyInternal({ headers, method, path: url, body: raw, keys: parseKeyRing(`ws:${WS_KEY}`), nowMs: Date.now(), replay: this.replay });
    if (!verified.ok || verified.kid !== "ws") return send(401, { error: { code: "unauthorized" } });
    const body = raw.length ? JSON.parse(raw.toString("utf8")) : null;
    this.calls.push({ method, path: url, kid: verified.kid, body });
    try {
      if (method === "GET" && url === "/api/internal/tournaments/schedule") return send(200, { data: ScheduleData.parse({ items: [this.item] }) });
      if (method === "POST" && url.endsWith("/pairings")) return send(200, { data: { results: await this.pairings(body.pairs) } });
      if (method === "POST" && url.endsWith("/start")) return send(200, { data: { outcome: "noop", status: "active" } });
      if (method === "POST" && url.endsWith("/finalize")) return send(200, { data: await this.finalize(body) });
      return send(404, { error: { code: "not_found" } });
    } catch (error) {
      console.error(error);
      return send(500, { error: { code: "internal" } });
    }
  }

  /**
   * INT-10 exactly as the web route does it: @repo/domain's `createPairings` (the tournament row FOR SHARE, the
   * participants, eligibility, P2's game rows, idempotent by `clientPairId`) and `toLiveGameWire` (verify-1-cycle-2
   * tests-quality 6: the stub had its own copy of the web). `isMember` is P1's rule with the paywall switched off, as
   * the web runs it locally (the `ent = 0` refusal is the socket's own, from the token).
   */
  private async pairings(pairs: { whiteRef: string; blackRef: string; clientPairId: string }[]): Promise<any[]> {
    const out = await createPairings(txRunner(), { slug: this.item.slug, pairs, now: new Date() }, { isMember: (b) => b.isActive });
    assert.equal(out.kind, "ok");
    if (out.kind !== "ok") return [];
    return out.results.map((r) => {
      if (!r.ok) return { clientPairId: r.clientPairId, ok: false, code: r.code };
      const wire = LiveGameRecordWire.parse(JSON.parse(JSON.stringify(toLiveGameWire(r.game))));
      // The wire round trip is exact (C2 serialises with the same function).
      const back = liveGameRecordFromWire(wire, r.game.tournament?.slug ?? null);
      assert.deepEqual({ ...back, meta: null, tournament: null }, { ...r.game, meta: null, tournament: null });
      return { clientPairId: r.clientPairId, ok: true, game: wire };
    });
  }

  /** INT-11b as the web route does it: @repo/domain's `finalizeTournament` (plan §8.7). */
  private async finalize(body: { at?: string; forced?: boolean } | null): Promise<{ finalVersion: number; podium: unknown[] }> {
    const out = await finalizeTournament(txRunner(), { slug: this.item.slug, now: body?.at ? new Date(body.at) : new Date(), forced: body?.forced === true });
    if (out.kind === "refused") throw Object.assign(new Error(`finalize refused: ${JSON.stringify(out.refusal)}`), { status: 409 });
    return { finalVersion: out.finalVersion, podium: out.podium };
  }
}

/**
 * A real arena game starts with the 30 s study (INT-10 writes phase WAITING, P2's rule for a non-initial start): both
 * players press Ready (`study:ready`), as the game screen's button does, and the first move is then accepted.
 */
async function pastStudy(white: any, black: any, gameRef: string): Promise<void> {
  for (const s of [white, black]) {
    const ack = await cmd(s, "study:ready", { ref: gameRef });
    assert.equal(ack.ok, true, JSON.stringify(ack));
  }
}

/** The web's interactive-transaction runner over the owner connection (lib/data/tournaments `tournamentTx`). */
function txRunner(): TransactionRunner {
  const db = adminDb();
  return { $transaction: (fn, options) => db.$transaction((tx) => fn(tx as never), options) };
}

describe("socket arena integration (Postgres, TOURNAMENT_ENGINE=on)", { skip: DB_SKIP, timeout: 180_000 }, () => {
  const web = new StubWeb();
  const made = { users: [] as bigint[], tournaments: [] as bigint[] };
  let players: User[] = [];
  let watcher: User;
  let lapsed: User;
  let tournamentId: bigint;
  let server: { url: string; booted: BootedServer; sql: CountedDb } | null = null;

  async function boot(): Promise<{ url: string; booted: BootedServer; sql: CountedDb }> {
    const sql = socketDb();
    const booted = await bootServer({
      env: testEnv({ TOURNAMENT_ENGINE: "on", WEB_APP_URL: web.url, INTERNAL_API_SECRET: RING }),
      db: sql.db,
      log: SILENT_LOGGER,
      metrics: createMemoryMetrics(),
      timing: testTiming({}, { checkpointMaxAgeMs: 300 }),
      journalDir: newJournalDir(),
      journal: { fsyncEveryMs: 20 },
      loopLag: staticLoopLag(0),
      drainTimeoutMs: 5_000,
      outbox: { backoffBaseMs: 100 },
      restoreWindowMs: 1,
    });
    try {
      const port = await booted.handle.listen(0, "127.0.0.1");
      await booted.restore();
      await booted.handle.arena!.start();
      await until(() => booted.handle.arena!.mirrorOf(web.item.slug)?.isLoaded === true, 5_000, "mirror loaded at boot");
      return { url: `http://127.0.0.1:${port}`, booted, sql };
    } catch (error) {
      // A failed boot must not leave a server (and its INT-9 retry loop) keeping the test process alive.
      await booted.stop();
      await sql.db.$disconnect();
      throw error;
    }
  }

  async function stopServer(): Promise<void> {
    if (!server) return;
    closeAllClients();
    await server.booted.stop();
    await server.sql.db.$disconnect();
    server = null;
  }

  before(async () => {
    const db = adminDb();
    await web.start();
    players = [await makeUser("vera"), await makeUser("owl"), await makeUser("rook"), await makeUser("pawn")];
    watcher = await makeUser("watch");
    lapsed = await makeUser("lapsed");
    made.users.push(...[...players, watcher, lapsed].map((u) => u.id));
    const slug = `int-arena-${Date.now().toString(36)}`;
    const now = Date.now();
    const t = await db.$queryRaw<{ id: bigint; ref: string }[]>(Prisma.sql`
      INSERT INTO tournaments ("referenceId", name, mode, status, slug, "initialTimeSeconds", "incrementSeconds", "durationMinutes",
                               "scheduledStartAt", "lobbyOpensAt", "startedAt", "endsAt", "lateJoinUntil", "createdByUserId", "updatedAt")
      VALUES (${ref()}, 'Integration Arena', 'FREE', 'ACTIVE', ${slug}, 300, 3, 60,
              ${new Date(now - 10 * 60_000)}, ${new Date(now - 70 * 60_000)}, ${new Date(now - 10 * 60_000)}, ${new Date(now + 50 * 60_000)},
              ${new Date(now + 40 * 60_000)}, ${players[0]!.id}, now())
      RETURNING id, "referenceId" AS ref`);
    tournamentId = t[0]!.id;
    made.tournaments.push(tournamentId);
    // TOU-4a's use case (@repo/domain joinTournament: the counter, joinOrder, seed and the name snapshot), a late entry
    // into the live arena; the arena row itself is written as ADM-8b leaves a started one (the web's admin service is
    // not reachable from this package).
    let order = 0;
    for (const u of [...players, lapsed]) {
      const joined = await joinTournament(txRunner(), { slug, userId: u.id, userRef: u.ref, name: u.name ?? "Player", ratingFor: () => 1184, inviteCode: null, now: new Date() });
      assert.equal(joined.kind, "joined", JSON.stringify(joined, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
      order++;
    }
    web.item = {
      v: 1,
      slug,
      ref: t[0]!.ref,
      id: tournamentId.toString(),
      status: "active",
      name: "Integration Arena",
      startsAt: new Date(now - 10 * 60_000).toISOString(),
      endsAt: new Date(now + 50 * 60_000).toISOString(),
      lobbyOpensAt: new Date(now - 70 * 60_000).toISOString(),
      lateJoinUntil: new Date(now + 40 * 60_000).toISOString(),
      durationMinutes: 60,
      positions: [{ order: 0, fen: INITIAL_FEN, label: "Starting position" }],
      clock: { preset: "5+3", initialSeconds: 300, incrementSeconds: 3 },
      pool: "blitz",
      maxGameSec: 1_110,
      startDelays: 0,
      participantCount: order,
      maxParticipants: 64,
    };
    server = await boot();
  });

  after(async () => {
    await stopServer();
    await web.stop();
    const db = adminDb();
    if (made.tournaments.length) {
      await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "gameId" IN (SELECT id FROM games WHERE "tournamentId" = ANY(${made.tournaments}::bigint[]))`);
      await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE "tournamentId" = ANY(${made.tournaments}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM tournaments WHERE id = ANY(${made.tournaments}::bigint[])`);
    }
    if (made.users.length) {
      await db.$executeRaw(Prisma.sql`DELETE FROM user_stats WHERE "userId" = ANY(${made.users}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${made.users}::bigint[])`);
    }
    await disconnectAdmin();
  });

  const slug = () => web.item.slug;
  const sig = (method: "GET" | "POST", path: string, body: string, kid: "web" | "ops") =>
    signInternal({ keys: parseKeyRing(RING), method, path, body, nowMs: Date.now(), kid });

  test("watch: the ack shape (version from the mirror's read, live count, top board, me)", async () => {
    const W = await connect(server!.url, watcher);
    const ack = await cmd(W.socket, "tournament:watch", { slug: slug() });
    const ok = TournamentWatchOk.parse(ack);
    assert.deepEqual([ok.standingsVersion, ok.liveCount, ok.topBoard, ok.me], [0, 0, null, null], "a non-participant: me = null");
    const P = await connect(server!.url, players[0]!, { r: R });
    const mine = TournamentWatchOk.parse(await cmd(P.socket, "tournament:watch", { slug: slug() }));
    assert.deepEqual(mine.me, { searching: null, inGameRef: null });
    // Signed in with the socket's `ws` key on every web call so far (INT-9 at boot).
    assert.ok(web.calls.length >= 1 && web.calls.every((c) => c.kid === "ws"));
  });

  test("two searchers pair: `tournament:paired` on their own user rooms only; the game is played; one delta; game:result.tournament", async () => {
    const [vera, owl] = players;
    const W = (await connect(server!.url, watcher)).socket;
    await cmd(W, "tournament:watch", { slug: slug() });
    const watcherEvents = recordEvents(W, ["tournament:paired", "tournament:game_started", "tournament:standings_delta", "tournament:top_board", "tournament:game_ended"]);
    const A = (await connect(server!.url, vera!, { r: R })).socket;
    const B = (await connect(server!.url, owl!, { r: R })).socket;
    // A third socket of a participant who is not searching must not hear anyone's pairing (AS F-24).
    const C = (await connect(server!.url, players[2]!, { r: R })).socket;
    await cmd(C, "tournament:watch", { slug: slug() });
    const otherEvents = recordEvents(C, ["tournament:paired"]);
    const pairedA = waitFor<any>(A, "tournament:paired", 6_000);
    const pairedB = waitFor<any>(B, "tournament:paired", 6_000);
    const t0 = Date.now();
    assert.equal((await cmd(A, "tournament:find_match", { slug: slug() })).ok, true);
    assert.equal((await cmd(B, "tournament:find_match", { slug: slug() })).ok, true);
    const [pa, pb] = await Promise.all([pairedA, pairedB]);
    assert.ok(Date.now() - t0 < 3_000, "paired within the first tick plus one INT-10 call");
    assert.equal(pa.gameRef, pb.gameRef);
    assert.deepEqual([pa.color, pb.color].sort(), ["b", "w"]);
    assert.equal(pa.positionLabel, "Starting position");
    assert.equal(typeof pa.useq, "number", "a user-room delivery");
    assert.equal(web.count(/\/pairings$/), 1);
    await until(() => watcherEvents.some((e) => e.event === "tournament:game_started"));
    await delay(200);
    assert.equal(otherEvents.length, 0, "nobody else hears tournament:paired");
    assert.equal(watcherEvents.filter((e) => e.event === "tournament:paired").length, 0, "nor the room");

    const gameRef = pa.gameRef as string;
    const white = pa.color === "w" ? A : B;
    const black = pa.color === "w" ? B : A;
    const jw = await cmd(white, "game:join", { ref: gameRef });
    const jb = await cmd(black, "game:join", { ref: gameRef });
    assert.equal(jw.ok && jb.ok, true);
    await pastStudy(white, black, gameRef);
    assert.equal(jw.state.tournament.slug, slug(), "GameState.tournament in the join ack");
    // Before the first scored game: a place in the field (the join order breaks the 0-point tie) and 0 points.
    assert.equal(jw.state.tournament.points, 0, "0 points before the first scored game");
    assert.ok(Number.isInteger(jw.state.tournament.place) && jw.state.tournament.place >= 1 && jw.state.tournament.place <= jw.state.tournament.of, "a place in the field");
    const result = waitFor<any>(white, "game:result", 8_000);
    // Moves spread over ~2 s (more than one throttle window), then a pause past the window so the trailing emit
    // carries the final position before the game ends.
    for (let i = 0; i < SIX.length; i++) {
      if (i > 0) await delay(400);
      const ack = await move(i % 2 === 0 ? white : black, gameRef, i, SIX[i]!);
      assert.equal(ack.ok, true, JSON.stringify(ack));
    }
    await delay(1_200);
    assert.deepEqual(await cmd(black, "game:resign", { ref: gameRef }), { ok: true });
    const res = await result;
    const t = GameResultTournament.parse(res.tournament);
    assert.deepEqual([t.sides.w.points, t.sides.b.points, t.sides.w.rank], [2, 0, 1]);
    assert.equal(t.of, 5);
    await until(() => watcherEvents.some((e) => e.event === "tournament:standings_delta"), 5_000);
    await delay(300);
    const deltas = watcherEvents.filter((e) => e.event === "tournament:standings_delta").map((e) => TournamentStandingsDeltaEvent.parse(e.payload));
    assert.equal(deltas.length, 1, "one delta per scoring finish");
    assert.equal(deltas[0]!.version, 1);
    assert.deepEqual(deltas[0]!.rows.map((r) => [r.rank, r.score, r.games]), [[1, 2, 1], [5, 0, 1]], "server ranks: the winner first, the loser after every 0-game player");
    // The top board followed the game, at most once per second (the trailing emit has the final position).
    const boards = watcherEvents.filter((e) => e.event === "tournament:top_board").map((e) => TournamentTopBoardEvent.parse(e.payload));
    assert.ok(boards.length >= 2, `top board emits: ${boards.length}`);
    for (let i = 1; i < boards.length; i++) assert.ok(boards[i]!.at - boards[i - 1]!.at >= 990, "≤ 1 per second");
    assert.equal(boards.at(-1)!.moveNo, 3);
    // The trailing emit carries the latest position a spectator may see: the top board is a spectator view, so the
    // last ply (g8f6) stays withheld (P2's one-ply spectator delay, phase-02 plan 8.10) and f1c4 is the last shown.
    assert.deepEqual(boards.at(-1)!.lastMove, ["f1", "c4"], "the trailing emit carries the final spectator position");
    assert.ok(watcherEvents.some((e) => e.event === "tournament:game_ended"));
    // The rows the finish statement wrote.
    const rows = await adminDb().$queryRaw<{ color: string; pts: number; fire: boolean }[]>(Prisma.sql`
      SELECT gp.color, gp."tournamentPoints" AS pts, gp."tournamentFire" AS fire FROM game_players gp JOIN games g ON g.id = gp."gameId"
       WHERE g."referenceId" = ${gameRef} ORDER BY gp.color DESC`);
    assert.deepEqual(rows.map((r) => [r.color, r.pts, r.fire]), [["w", 2, false], ["b", 0, false]]);
  });

  test("find_match refused for a token with ent = 0 (not_member + reason)", async () => {
    const L = (await connect(server!.url, lapsed, { r: R, ent: 0 })).socket;
    const ack = await cmd(L, "tournament:find_match", { slug: slug() });
    assert.deepEqual([ack.ok, ack.code, ack.reason], [false, "not_member", "expired"]);
  });

  test("Neon-suspend simulation: the socket's connections die mid-arena; the next finish retries once and scores once", async () => {
    const [, , rook, pawn] = players;
    const A = (await connect(server!.url, rook!, { r: R })).socket;
    const B = (await connect(server!.url, pawn!, { r: R })).socket;
    const pairedA = waitFor<any>(A, "tournament:paired", 6_000);
    await cmd(A, "tournament:find_match", { slug: slug() });
    await cmd(B, "tournament:find_match", { slug: slug() });
    const p = await pairedA;
    const white = p.color === "w" ? A : B;
    const black = p.color === "w" ? B : A;
    await cmd(white, "game:join", { ref: p.gameRef });
    await cmd(black, "game:join", { ref: p.gameRef });
    await pastStudy(white, black, p.gameRef);
    await move(white, p.gameRef, 0, "e2e4");
    await delay(150);
    await move(black, p.gameRef, 1, "e7e5");
    const before = await adminDb().$queryRaw<{ v: number }[]>(Prisma.sql`SELECT "standingsVersion" AS v FROM tournaments WHERE id = ${tournamentId}`);
    assert.ok((await terminateBackends(server!.sql.appName)) >= 0);
    const result = waitFor<any>(white, "game:result", 10_000);
    assert.deepEqual(await cmd(black, "game:resign", { ref: p.gameRef }), { ok: true });
    const res = await result;
    assert.ok(res.tournament, "scored");
    const after_ = await adminDb().$queryRaw<{ v: number }[]>(Prisma.sql`SELECT "standingsVersion" AS v FROM tournaments WHERE id = ${tournamentId}`);
    assert.equal(after_[0]!.v, before[0]!.v + 1, "scored exactly once");
    const games = await adminDb().$queryRaw<{ g: number }[]>(Prisma.sql`
      SELECT "gamesPlayed" AS g FROM tournament_participants WHERE "tournamentId" = ${tournamentId} AND "userId" = ${rook!.id}`);
    assert.equal(games[0]!.g, 1);
  });

  test("drain: 409 { activeTournaments } during a live arena; `force` drains", async () => {
    const body = JSON.stringify({ v: 1 });
    const res = await fetch(`${server!.url}/internal/drain`, { method: "POST", headers: { ...sig("POST", "/internal/drain", body, "ops"), "content-type": "application/json" }, body });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { activeTournaments: 1 });
    const metrics = await fetch(`${server!.url}/internal/metrics`, { headers: sig("GET", "/internal/metrics", "", "ops") });
    const m = (await metrics.json()) as any;
    assert.equal(m.tournaments.active, 1);
    assert.ok(m.tournaments.findToPairedP50Ms >= 0);
    // A searcher is in the pool when the process goes away.
    const A = (await connect(server!.url, players[0]!, { r: R })).socket;
    // Past the per-user find_match window (plan §7.6: 1 per 2 s per user) of this player's earlier search.
    await delay(FIND_MATCH_USER_WINDOW_MS);
    const found = await cmd(A, "tournament:find_match", { slug: slug() });
    assert.equal(found.ok, true, JSON.stringify(found));
    const forced = JSON.stringify({ v: 1, force: true });
    const res2 = await fetch(`${server!.url}/internal/drain`, { method: "POST", headers: { ...sig("POST", "/internal/drain", forced, "ops"), "content-type": "application/json" }, body: forced });
    assert.equal(res2.status, 202);
    await until(() => !A.connected, 8_000, "the drained server closed the socket");
  });

  test("restart mid-search: the clients reconnect to the new process, search again and pair", async () => {
    await stopServer();
    server = await boot();
    const [vera, , rook] = players;
    const A = (await connect(server.url, vera!, { r: R })).socket;
    const B = (await connect(server.url, rook!, { r: R })).socket;
    const paired = waitFor<any>(A, "tournament:paired", 6_000);
    assert.equal((await cmd(A, "tournament:find_match", { slug: slug() })).ok, true);
    assert.equal((await cmd(B, "tournament:find_match", { slug: slug() })).ok, true);
    const p = await paired;
    assert.ok(p.gameRef);
    // Clean up: the game is aborted when nobody joins; finish it now so the arena has no live game left.
    const ws = p.color === "w" ? A : B;
    const bs = p.color === "w" ? B : A;
    await cmd(ws, "game:join", { ref: p.gameRef });
    await cmd(bs, "game:join", { ref: p.gameRef });
    await pastStudy(ws, bs, p.gameRef);
    await move(ws, p.gameRef, 0, "e2e4");
    await delay(150);
    await move(bs, p.gameRef, 1, "e7e5");
    const result = waitFor<any>(ws, "game:result", 8_000);
    await cmd(bs, "game:resign", { ref: p.gameRef });
    await result;
    await delay(200);
  });
});
