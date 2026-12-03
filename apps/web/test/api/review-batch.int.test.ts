/**
 * The own-games bulk actions (phase-10 plan §7.3 P10-1 / P10-2, §12.2 `review-batch.test.ts`, §12.7 PGN export) and
 * G1's P10 filters on a real Postgres with games played through the live writers (players-world.ts):
 *   - P10-1: each eligible finished game gets ONE `ANALYZE_GAME` job at JOB_PRIORITY.REVIEW_BATCH with a per-batch
 *     `fairSeq`, the game flips to QUEUED and the members' gamesVersion is bumped (P3's enqueue statement); done games
 *     count as `alreadyDone`; another member's game is `not_player`, a live one `in_progress`; a second call does not
 *     add jobs; the worker is kicked once in `after()`; Idempotency-Key required; member only (402);
 *   - P10-2: the downloaded PGN replays with chess.js and every game's final FEN equals `games.fen`; the Seven Tag
 *     Roster is present; `private, no-store` + attachment; an aborted `all=1` download stops reading pages;
 *   - G1 `src` / `legend` filters (the own Games tab) narrow the archive.
 * The worker taking the queued jobs to done is the @p10 e2e (profile-own.spec.ts) on the local stack.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Chess } from "chess.js";
import { ok } from "@repo/contracts/http/envelope";
import { ReviewBatchData } from "@repo/contracts/http/profile";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { Prisma, PrismaClient } from "@repo/db";
import { createMatchedGame } from "@repo/db/live";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { rawDb } from "@/lib/games/snapshot.server";
import { routeStatements } from "../helpers/query-counter";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { INITIAL_FEN, cleanPlayers, makePlayer, playGames, runId, type PlayedGame, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("P10 bulk review and PGN export (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let me!: Player;
  let opp!: Player;
  let third!: Player;
  let mine: PlayedGame[] = [];
  let foreign!: PlayedGame;
  let liveRef = "";
  const kicks: unknown[] = [];
  const restores: (() => void)[] = [];
  let savedRing: string | undefined;
  const savedWorker = process.env.ANALYSIS_WORKER_URL;
  const H: Record<string, RouteHandler> = {};

  before(async () => {
    savedRing = process.env.INTERNAL_API_SECRET;
    // kid `webwk` signs web → worker kicks (P3); the transport is captured, so no worker is needed here.
    process.env.INTERNAL_API_SECRET = `web:${randomBytes(32).toString("base64")},webwk:${randomBytes(32).toString("base64")}`;
    process.env.ANALYSIS_WORKER_URL = "http://127.0.0.1:9"; // never dialled: the transport is captured
    db = new PrismaClient();
    me = await makePlayer(db, "ga", run);
    opp = await makePlayer(db, "gb", run);
    third = await makePlayer(db, "gc", run);
    mine = await playGames(db, me, opp, { count: 7 });
    foreign = (await playGames(db, opp, third, { count: 1, skip: 7 }))[0]!;
    const live = await createMatchedGame(db, {
      white: { userId: me.id, name: me.name, rating: 1500 },
      black: { userId: third.id, name: third.name, rating: 1500 },
      initialSeconds: 300,
      incrementSeconds: 3,
      startingFen: INITIAL_FEN,
      ratedEligible: false,
      startsAt: new Date(),
      joinDeadline: new Date(Date.now() + 15_000),
    });
    liveRef = live.ref;
    // A finished online game already queues its own review (P3's finish fragment). Four of these games are made the
    // way imported and pre-P3 games look (no job, NONE): those are what a bulk review actually queues; two keep their
    // finish-time job (already queued); one is reviewed (DONE).
    const fresh = mine.slice(1, 5).map((g) => g.ref);
    await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "gameId" IN (SELECT id FROM games WHERE "referenceId" = ANY(${fresh}::text[]))`);
    await db.$executeRaw(Prisma.sql`UPDATE games SET "analysisStatus" = 'NONE' WHERE "referenceId" = ANY(${fresh}::text[])`);
    await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "gameId" IN (SELECT id FROM games WHERE "referenceId" = ${mine[0]!.ref})`);
    await db.$executeRaw(Prisma.sql`UPDATE games SET "analysisStatus" = 'DONE' WHERE "referenceId" = ${mine[0]!.ref}`);
    const profile = await import("@/lib/services/profile");
    const kick = await import("@/lib/services/analysis/kick");
    restores.push(profile.setAccountV3Flag(async () => true));
    restores.push(
      kick.setKickTransport(async (_url, init) => {
        kicks.push(JSON.parse(String(init.body)));
        return new Response("{}", { status: 202 });
      }),
    );
    H.review = (await import("@/app/api/me/games/review-batch/route")).POST as RouteHandler;
    H.export = (await import("@/app/api/me/games/export.pgn/route")).GET as RouteHandler;
    H.games = (await import("@/app/api/me/games/route")).GET as RouteHandler;
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    if (savedRing === undefined) delete process.env.INTERNAL_API_SECRET;
    else process.env.INTERNAL_API_SECRET = savedRing;
    if (savedWorker === undefined) delete process.env.ANALYSIS_WORKER_URL;
    else process.env.ANALYSIS_WORKER_URL = savedWorker;
    await cleanPlayers(db, [me, opp, third]);
    await db.$disconnect();
  });

  const member = (): Viewer => viewerFixture({ id: me.id, ref: me.ref, user: { name: me.name } });

  async function call(init: { method: string; path: string; body?: unknown; key?: string | null }, viewer: Viewer = member()) {
    const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: "user_me", viewer, clock: Date.now() });
    try {
      const headers: Record<string, string> = {};
      if (init.body !== undefined) headers["content-type"] = "application/json";
      if (init.key !== null) headers["idempotency-key"] = init.key ?? randomUUID();
      const req = request(init.path, { method: init.method, headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
      const res = await H[init.method === "POST" ? "review" : "export"]!(req, noParams());
      const statements = routeStatements(t.recorded);
      for (const task of t.recorded.afterTasks) await task();
      return { res, after: t.recorded.afterTasks, statements };
    } finally {
      t.restore();
    }
  }

  it("P10-1: one REVIEW_BATCH job per eligible game, QUEUED + gamesVersion bump, done/foreign/live classified; no duplicates", async () => {
    const version = async () => (await db.$queryRaw<{ v: number }[]>(Prisma.sql`SELECT "gamesVersion" AS v FROM users WHERE id = ${me.id}`))[0]!.v;
    const before = await version();
    const refs = [...mine.map((g) => g.ref), foreign.ref, liveRef];
    const r = await call({ method: "POST", path: "/api/me/games/review-batch", body: { refs } });
    assert.equal(r.res.status, 200, await r.res.clone().text());
    const out = ok(ReviewBatchData).parse(await r.res.json()).data;
    assert.equal(out.alreadyDone, 1);
    assert.equal(out.queued, mine.length - 1);
    assert.deepEqual(out.skipped.sort((x, y) => x.ref.localeCompare(y.ref)), [
      { ref: foreign.ref, reason: "not_player" },
      { ref: liveRef, reason: "in_progress" },
    ].sort((x, y) => x.ref.localeCompare(y.ref)));
    const fresh = mine.slice(1, 5).map((g) => g.ref);
    const jobs = await db.$queryRaw<{ ref: string; priority: number; fairSeq: number; status: string; kind: string }[]>(Prisma.sql`
      SELECT g."referenceId" AS ref, j.priority, j."fairSeq", j.status::text AS status, j.kind::text AS kind
        FROM jobs j JOIN games g ON g.id = j."gameId" WHERE g."referenceId" = ANY(${fresh}::text[]) ORDER BY j."fairSeq"`);
    assert.equal(jobs.length, fresh.length, "one job per game that had none");
    for (const j of jobs) {
      assert.equal(j.kind, "ANALYZE_GAME");
      assert.equal(j.priority, JOB_PRIORITY.REVIEW_BATCH);
      assert.equal(j.status, "QUEUED");
    }
    assert.deepEqual(jobs.map((j) => j.fairSeq), jobs.map((_, i) => i), "fair order inside the batch");
    const statuses = await db.$queryRaw<{ s: string }[]>(Prisma.sql`SELECT "analysisStatus"::text AS s FROM games WHERE "referenceId" = ANY(${mine.slice(1).map((g) => g.ref)}::text[])`);
    assert.ok(statuses.every((x) => x.s === "QUEUED"));
    assert.ok((await version()) > before, "the archive ETag moves");
    assert.equal(r.after.length, 1, "one task in after()");
    assert.equal(kicks.length, 1, "one worker kick");
    assert.equal((kicks[0] as { reason: string }).reason, "opened");
    // verify-1 C5 (plan §7.3 "one batched statement"): the classification read + ONE enqueue for all eligible games,
    // whatever their number (the idempotency record's statements are the route's, counted the same either way).
    const single = await call({ method: "POST", path: "/api/me/games/review-batch", body: { refs: [mine[1]!.ref] } });
    assert.equal(single.res.status, 200);
    assert.equal(r.statements, single.statements, `${mine.length - 1} eligible games cost the same statements as one`);
    const again = await call({ method: "POST", path: "/api/me/games/review-batch", body: { refs: mine.map((g) => g.ref) } });
    const out2 = ok(ReviewBatchData).parse(await again.res.json()).data;
    assert.equal(out2.queued, mine.length - 1, "already queued games count as queued");
    const count = await db.$queryRaw<{ n: number; games: number }[]>(Prisma.sql`SELECT count(*)::int AS n, count(DISTINCT j."gameId")::int AS games
      FROM jobs j JOIN games g ON g.id = j."gameId" WHERE g."referenceId" = ANY(${mine.map((g) => g.ref)}::text[])`);
    assert.equal(count[0]!.n, count[0]!.games, "never two jobs for one game");
  });

  it("P10-1: Idempotency-Key required; non-member → 402", async () => {
    const noKey = await call({ method: "POST", path: "/api/me/games/review-batch", body: { refs: [mine[1]!.ref] }, key: null });
    assert.equal(noKey.res.status, 400);
    const lapsed = viewerFixture({ id: me.id, ref: me.ref, entitlement: { member: false, state: "lapsed", trial: { used: true, eligible: false }, neverPaid: false } });
    const r = await call({ method: "POST", path: "/api/me/games/review-batch", body: { refs: [mine[1]!.ref] } }, lapsed);
    assert.equal(r.res.status, 402);
  });

  it("P10-2: the PGN replays with chess.js; every final FEN equals games.fen; attachment, private no-store", async () => {
    const refs = mine.map((g) => g.ref);
    const r = await call({ method: "GET", path: `/api/me/games/export.pgn?refs=${refs.join(",")}`, key: null });
    assert.equal(r.res.status, 200);
    assert.equal(r.res.headers.get("cache-control"), "private, no-store");
    assert.match(r.res.headers.get("content-type") ?? "", /^text\/x-chess-pgn/);
    assert.match(r.res.headers.get("content-disposition") ?? "", new RegExp(`attachment; filename="replaychess-${me.username}-\\d{4}-\\d{2}-\\d{2}\\.pgn"`));
    const text = await r.res.text();
    const pgns = text.split(/\n\n(?=\[Event )/).map((s) => s.trim()).filter(Boolean);
    assert.equal(pgns.length, refs.length);
    const fens = new Map((await db.$queryRaw<{ ref: string; fen: string }[]>(Prisma.sql`SELECT "referenceId" AS ref, fen FROM games WHERE "referenceId" = ANY(${refs}::text[])`)).map((x) => [x.ref, x.fen]));
    for (const pgn of pgns) {
      for (const tag of ["Event", "Site", "Date", "Round", "White", "Black", "Result"]) assert.match(pgn, new RegExp(`\\[${tag} "`), tag);
      const chess = new Chess();
      chess.loadPgn(pgn);
      const ref = refs.find((x) => pgn.includes(`/game/${x}"]`));
      assert.ok(ref, "the PGN names its game");
      assert.equal(chess.fen(), fens.get(ref!), `final position of ${ref}`);
    }
  });

  it("P10-2: an aborted all=1 download stops reading pages", async () => {
    const { exportPgnStream } = await import("@/lib/services/profile");
    const { prisma } = await import("@/lib/prisma");
    const ctl = new AbortController();
    const pages: number[] = [];
    const stream = exportPgnStream(rawDb(prisma), me.id, { all: "1" }, ctl.signal, { onPage: (n) => pages.push(n), pageSize: 2 });
    const reader = stream.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    ctl.abort();
    const rest = await reader.read();
    assert.equal(rest.done, true, "the stream ends after the abort");
    assert.deepEqual(pages, [1], "no page was read after the abort");
    const full: number[] = [];
    const all = exportPgnStream(rawDb(prisma), me.id, { all: "1" }, new AbortController().signal, { onPage: (n) => full.push(n), pageSize: 2 });
    const text = await new Response(all).text();
    assert.equal(full.length, Math.ceil(mine.length / 2), "without an abort every page is read");
    assert.equal(text.split("[Event ").length - 1, mine.length);
  });

  it("G1 src / legend filters (the own Games tab) narrow the archive", async () => {
    const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: "user_me", viewer: member(), clock: Date.now() });
    try {
      const all = await (await H.games!(request("/api/me/games?src=replay"), noParams())).json();
      assert.equal(all.meta.filteredTotal, mine.length);
      const legend = await (await H.games!(request("/api/me/games?legend=1"), noParams())).json();
      assert.equal(legend.meta.filteredTotal, 0, "no legend games");
      const imported = await (await H.games!(request("/api/me/games?src=chesscom,lichess"), noParams())).json();
      assert.equal(imported.meta.filteredTotal, 0);
    } finally {
      t.restore();
    }
  });
});
