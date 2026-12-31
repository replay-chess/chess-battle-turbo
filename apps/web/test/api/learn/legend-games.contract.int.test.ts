/**
 * Phase-08 plan §12.2 rows "PLAY-1 legend" and "PLAY-4 legend", through the real route() handlers (POST /api/games,
 * GET /api/games/[ref], POST …/checkpoint, POST …/complete) on a real Postgres with every migration and the seeded
 * catalogue: the five verified practice positions written by WP-0's B11/B3 from the committed source scores
 * (content/positions/sources/*.pgn). The moves played are the real games' moves (24.Rxd4 cxd4 25.Re7+ …), read from
 * those scores. `learn-v3` is turned on the real way (FLAGS_OVERRIDE with the test hooks), never through a seam; the
 * rate limiter is the real durable one. Next's Data Cache is an in-memory stand-in with the same semantics.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only (it creates users and games, and one case moves a
 * position's `availableFrom`, restored in `finally`): stage A runs it on `wp6_legend` (rc-p8-int1-pg, a clone of the
 * CI-seeded p8ci template), never on the shared stack's rc-p8-dev-pg `replay`.
 */
import "../../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { Chess } from "chess.js";
import { CompleteResponse, GameCreateResponse, GameDetailResponse } from "@repo/contracts/http/games";
import { JOB_PRIORITY, analyzeDedupeKey } from "@repo/contracts/internal/jobs";
import { ok } from "@repo/contracts/http/envelope";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, noParams, request, viewerFixture } from "../../helpers/route-harness";
import { WEB } from "../../helpers/route-modules";
import { holdCatalogLock } from "../../helpers/catalog-lock";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
// learn-v3 through the real flag path: FLAGS_OVERRIDE is honoured with the test hooks on (lib/env-server.ts).
process.env.NEXT_PUBLIC_APP_ENV = "test";
process.env.ALLOW_TEST_HOOKS = "1";
const FLAGS_ON = "learn-v3:on";
const FLAGS_OFF = "learn-v3:off";
process.env.FLAGS_OVERRIDE = FLAGS_ON;

type Handlers = { POST?: RouteHandler; GET?: RouteHandler };
type Who = "a" | "b" | "r";

const KT = "kasparov-topalov-1999";
const BF = "byrne-fischer-1956";
const OPERA = "opera-game";
const SOURCES = path.join(WEB, "content/positions/sources");

/** The real game's moves (UCI) after the practice position, from the committed source score. */
function continuation(slug: string, fen: string, plies: number): string[] {
  const chess = new Chess();
  chess.loadPgn(readFileSync(path.join(SOURCES, `${slug}.pgn`), "utf8"));
  const verbose = chess.history({ verbose: true });
  const target = fen.split(" ").slice(0, 4).join(" ");
  const walk = new Chess();
  let i = 0;
  while (i < verbose.length && walk.fen().split(" ").slice(0, 4).join(" ") !== target) walk.move(verbose[i++]!.san);
  return verbose.slice(i, i + plies).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
}

describe("PLAY-1 / PLAY-4 legend practice (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  const run = Date.now().toString(36);
  const users = {} as Record<Who, { id: bigint; ref: string; name: string }>;
  let create: Handlers, detail: Handlers, checkpoint: Handlers, complete: Handlers;
  let ktFen = "";
  let realLimiter: typeof import("@/lib/rate-limit-db").checkRateLimit;
  const store = new Map<string, string>();
  const dataCache = <T,>(fn: () => Promise<T>, keyParts: string[]) => async (): Promise<T> => {
    const key = keyParts.join("|");
    if (!store.has(key)) store.set(key, JSON.stringify(await fn()));
    return JSON.parse(store.get(key)!) as T;
  };

  const viewerOf = (who: Who) =>
    viewerFixture({
      id: users[who].id,
      ref: users[who].ref,
      user: { name: users[who].name, ref: users[who].ref },
      ...(who === "r" ? { entitlement: { member: false, entitled: false, state: "none", trial: { used: false } } } : {}),
    });

  async function call(
    h: Handlers,
    method: "GET" | "POST",
    p: string,
    who: Who | null,
    init: { body?: unknown; headers?: Record<string, string>; params?: Record<string, string>; limiter?: boolean } = {},
  ) {
    const t = installTestDeps({
      userId: who ? `user_lp_${who}_${run}` : null,
      viewer: who ? viewerOf(who) : null,
      env: { ROUTE_VALIDATE_RESPONSES: "1" },
      clock: Date.now(),
      overrides: { dataCache: dataCache as never, ...(init.limiter ? { checkRateLimit: realLimiter } : {}) },
    });
    try {
      const handler = (method === "GET" ? h.GET : h.POST)!;
      const body = init.body === undefined ? undefined : JSON.stringify(init.body);
      const res = await handler(request(p, { method, headers: { "content-type": "application/json", ...init.headers }, body }), noParams(init.params ?? {}));
      return { res, after: t.recorded.afterTasks.length, logs: t.recorded.logs, spans: [...t.recorded.spans], messages: [...t.recorded.messages] };
    } finally {
      t.restore();
    }
  }

  const legendBody = (slug: string, extra: Record<string, unknown> = {}) => ({ mode: "LEGEND_BOT", start: { kind: "legend_position", slug }, ...extra });

  async function createGame(who: Who, body: unknown, key: string = randomUUID(), opts: { limiter?: boolean } = {}) {
    return (await call(create, "POST", "/api/games", who, { body, headers: { "Idempotency-Key": key }, ...opts })).res;
  }

  async function created(who: Who, body: unknown) {
    const res = await createGame(who, body);
    assert.equal(res.status, 201, await res.clone().text());
    return ok(GameCreateResponse).parse(await res.json()).data.game;
  }

  const gameRow = async (ref: string) =>
    (
      await db.$queryRaw<
        {
          id: bigint;
          status: string;
          endMethod: string | null;
          seriesNo: number;
          studySeconds: number;
          rematchOfId: bigint | null;
          botElo: number;
          initialTimeSeconds: number;
          incrementSeconds: number;
          meta: Record<string, unknown>;
          analysisStatus: string;
          whitePlayerId: bigint | null;
          blackPlayerId: bigint | null;
        }[]
      >(Prisma.sql`SELECT id, status::text AS status, "endMethod"::text AS "endMethod", "seriesNo", "studySeconds", "rematchOfId", "botElo",
                          "initialTimeSeconds", "incrementSeconds", meta, "analysisStatus"::text AS "analysisStatus", "whitePlayerId", "blackPlayerId"
                     FROM games WHERE "referenceId" = ${ref}`)
    )[0]!;

  async function checkpointMoves(who: Who, ref: string, moves: string[]) {
    const { res } = await call(checkpoint, "POST", `/api/games/${ref}/checkpoint`, who, {
      params: { ref },
      body: { rev: moves.length, moves, clocksMs: moves.map((_, i) => 300_000 - i * 1_000), assists: { hints: 0, undos: 0 } },
    });
    assert.equal(res.status, 204, await res.clone().text());
  }

  async function completeGame(who: Who, ref: string, body: Record<string, unknown>) {
    const out = await call(complete, "POST", `/api/games/${ref}/complete`, who, { params: { ref }, body });
    return out;
  }

  let releaseCatalog: () => Promise<void> = async () => undefined;

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    // Every test here starts from the seeded practice set: no other P8 suite's temporary catalogue change while it runs.
    releaseCatalog = await holdCatalogLock(db);
    for (const who of ["a", "b", "r"] as const) {
      const u = await db.user.create({
        data: { googleId: `user_lp_${who}_${run}`, email: `lp-${who}-${run}@example.test`, name: `Legend Int ${who.toUpperCase()}`, code: `L${who}${run.slice(-4)}`.toUpperCase(), stats: { create: {} } },
        select: { id: true, referenceId: true, name: true },
      });
      users[who] = { id: u.id, ref: u.referenceId, name: u.name };
    }
    await db.user.upsert({
      where: { code: "CHESS_BOT_001" },
      create: { code: "CHESS_BOT_001", googleId: "bot_system_user", email: "bot@replaychess.local", name: "Chess Bot" },
      update: {},
    });
    const kt = await db.chessPosition.findFirstOrThrow({ where: { slug: KT, verifiedAt: { not: null } }, select: { fen: true } });
    ktFen = kt.fen;
    create = (await import("@/app/api/games/route")) as Handlers;
    detail = (await import("@/app/api/games/[ref]/route")) as Handlers;
    checkpoint = (await import("@/app/api/games/[ref]/checkpoint/route")) as Handlers;
    complete = (await import("@/app/api/games/[ref]/complete/route")) as Handlers;
    realLimiter = (await import("@/lib/rate-limit-db")).checkRateLimit;
  });

  beforeEach(() => {
    store.clear();
    process.env.FLAGS_OVERRIDE = FLAGS_ON;
  });

  after(async () => {
    const ids = Object.values(users).map((u) => u.id);
    await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "gameId" IN (SELECT id FROM games WHERE "creatorId" = ANY(${ids}::bigint[]))`);
    await db.$executeRaw(Prisma.sql`DELETE FROM idempotency_keys WHERE "userId" = ANY(${ids}::bigint[])`);
    await db.game.deleteMany({ where: { creatorId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await releaseCatalog();
    await db.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  // ── PLAY-1 ──────────────────────────────────────────────────────────────────────────────────────────────────────
  it("401 signed out; 402 subscription_required for a non-member (R)", async () => {
    assert.equal((await call(create, "POST", "/api/games", null, { body: legendBody(KT), headers: { "Idempotency-Key": randomUUID() } })).res.status, 401);
    const r = await createGame("r", legendBody(KT));
    assert.equal(r.status, 402);
    assert.equal(((await r.json()) as { error: { code: string } }).error.code, "subscription_required");
  });

  it("learn-v3 off → 400 validation_failed {reason: mode_not_available} (P2's answer unchanged)", async () => {
    process.env.FLAGS_OVERRIDE = FLAGS_OFF;
    const res = await createGame("a", legendBody(KT));
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: { code: string; details?: { reason?: string } } };
    assert.equal(body.error.code, "validation_failed");
    assert.equal(body.error.details?.reason, "mode_not_available");
  });

  it("404 for an unknown slug, an unverified position, an inactive one and a future availableFrom", async () => {
    for (const slug of ["no-such-position", "petrov-defense", "paulsen-morphy-1857"]) {
      const res = await createGame("a", legendBody(slug));
      assert.equal(res.status, 404, slug);
    }
    const prev = await db.chessPosition.findFirstOrThrow({ where: { slug: BF }, select: { availableFrom: true } });
    await db.chessPosition.updateMany({ where: { slug: BF }, data: { availableFrom: new Date(Date.now() + 86_400_000) } });
    try {
      assert.equal((await createGame("a", legendBody(BF))).status, 404);
    } finally {
      await db.chessPosition.updateMany({ where: { slug: BF }, data: { availableFrom: prev.availableFrom } });
    }
  });

  it("a new game: 201, LEGEND_BOT, hero colour, position tc, study 30 s (phase study), meta entry, the legend block, no spoiler", async () => {
    const key = randomUUID();
    const res = await createGame("a", legendBody(KT, { entry: "catalogue" }), key);
    assert.equal(res.status, 201, await res.clone().text());
    const text = await res.clone().text();
    const game = ok(GameCreateResponse).parse(await res.json()).data.game;
    assert.equal(game.mode, "BOT"); // the wire mode stays BOT (IC §0.13)
    assert.deepEqual(game.you, { role: "player", color: "w" });
    assert.equal(game.tc?.label, "5+3");
    assert.equal(game.phase, "study");
    assert.ok(game.study && game.study.endsAt > Date.now() + 20_000);
    assert.equal(game.startPly, 46);
    assert.equal(game.prefix.sans.split(" ").length, 46);
    assert.equal(game.position?.afterLabel, "after 23…Qd6");
    assert.deepEqual(game.legend, {
      slug: KT,
      heroName: "Kasparov",
      opponentName: "Topalov",
      heroSide: "w",
      heroLiving: true,
      legend: { slug: "garry-kasparov", short: "Kasparov" },
      seriesNo: 1,
      entry: "catalogue",
      next: { slug: BF, title: "D. Byrne vs Fischer" },
    });
    // 15.Rxd4 is in the prefix (a real earlier move); the spoiler is the legend's 24.Rxd4 (UCI d1d4) and the DTO keys.
    for (const spoiler of ["d1d4", "24.Rxd4", "legendMove", "legendMateMove"]) assert.ok(!text.includes(spoiler), spoiler);
    const row = await gameRow(game.ref);
    assert.equal(row.studySeconds, 30);
    assert.equal(row.seriesNo, 1);
    assert.equal(row.botElo, 1400); // no rating, no onboarding band: D8-9's 1400
    assert.equal(row.meta.entry, "catalogue");
    assert.equal(row.initialTimeSeconds, 300);

    // Same key → the same game, Idempotent-Replayed; same key + another body → 422 idempotency_key_reused.
    const again = await createGame("a", legendBody(KT, { entry: "catalogue" }), key);
    assert.equal(again.status, 201);
    assert.equal(again.headers.get("Idempotent-Replayed"), "true");
    assert.equal(ok(GameCreateResponse).parse(await again.json()).data.game.ref, game.ref);
    const reused = await createGame("a", legendBody(BF), key);
    assert.equal(reused.status, 422);
    assert.equal(((await reused.json()) as { error: { code: string } }).error.code, "idempotency_key_reused");

    // A new key, reason "new": the unstarted game is reused (< 2 plies).
    const reuse = await created("a", legendBody(KT));
    assert.equal(reuse.ref, game.ref);

    // GET /api/games/[ref] carries the same block and no spoiler.
    const { res: got } = await call(detail, "GET", `/api/games/${game.ref}`, "a", { params: { ref: game.ref } });
    assert.equal(got.status, 200);
    const gotText = await got.clone().text();
    const snap = ok(GameDetailResponse).parse(await got.json()).data.snapshot;
    assert.equal(snap.legend?.slug, KT);
    for (const spoiler of ["d1d4", "24.Rxd4", "legendMove"]) assert.ok(!gotText.includes(spoiler), spoiler);
    // Another member: 404 (bot games are private).
    assert.equal((await call(detail, "GET", `/api/games/${game.ref}`, "b", { params: { ref: game.ref } })).res.status, 404);
  });

  it("the study matrix: entry next / reason next → no study; legend entry → study; explicit colour honoured", async () => {
    const next = await created("b", legendBody(OPERA, { reason: "next", entry: "next" }));
    assert.equal(next.phase, "playing");
    assert.equal(next.study, null);
    assert.equal((await gameRow(next.ref)).studySeconds, 0);
    const black = await created("b", legendBody(BF, { entry: "legend", color: "w" }));
    assert.equal(black.phase, "study");
    assert.deepEqual(black.you, { role: "player", color: "w" });
    assert.equal(black.legend?.entry, "legend");
  });

  it("rematch swaps colours, sets rematchOfId and seriesNo + 1, no study; another member's or a non-legend parent → 404", async () => {
    const first = await created("a", legendBody(OPERA, { entry: "legend" }));
    const moves = continuation(OPERA, first.startFen, 3);
    await checkpointMoves("a", first.ref, moves);
    const done = await completeGame("a", first.ref, { rev: 3, moves, clocksMs: [299_000, 298_000, 297_000], result: "b", method: "resignation", assists: { hints: 1, undos: 0 }, endedAtClient: Date.now() });
    assert.equal(done.res.status, 200, await done.res.clone().text());
    const rematch = await created("a", legendBody(OPERA, { reason: "rematch", parentGameRef: first.ref }));
    assert.deepEqual(rematch.you, { role: "player", color: "b" });
    assert.equal(rematch.phase, "playing");
    assert.equal(rematch.legend?.seriesNo, 2);
    assert.equal(rematch.legend?.entry, "legend"); // the series keeps its entry (Back to Morphy)
    assert.equal(rematch.rematchOf, first.ref);
    const row = await gameRow(rematch.ref);
    assert.equal(row.rematchOfId, (await gameRow(first.ref)).id);
    assert.equal(row.studySeconds, 0);
    // The parent's assists were stored by complete (meta.assists, P2's field).
    assert.deepEqual((await gameRow(first.ref)).meta.assists, { hints: 1, undos: 0 });

    assert.equal((await createGame("b", legendBody(OPERA, { reason: "rematch", parentGameRef: first.ref }))).status, 404);
    const bot = await created("b", { mode: "BOT", start: { kind: "initial" }, color: "w" });
    assert.equal((await createGame("b", legendBody(OPERA, { reason: "rematch", parentGameRef: bot.ref }))).status, 404);
    // reason/parent rules (legendCreateProblems).
    assert.equal((await createGame("a", legendBody(OPERA, { reason: "rematch" }))).status, 400);
  });

  it("restart of an IN_PROGRESS parent aborts it in the same transaction (any ply count, meta.restarted); a COMPLETED parent stays", async () => {
    const parent = await created("a", legendBody(KT, { entry: "detail" }));
    const moves = continuation(KT, ktFen, 4);
    assert.deepEqual(moves.slice(0, 2), ["d1d4", "c5d4"]);
    await checkpointMoves("a", parent.ref, moves);
    const restarted = await created("a", legendBody(KT, { reason: "restart", parentGameRef: parent.ref }));
    assert.deepEqual(restarted.you, { role: "player", color: "w" });
    assert.equal(restarted.legend?.seriesNo, 2);
    assert.equal(restarted.phase, "playing"); // no study on a restart
    const aborted = await gameRow(parent.ref);
    assert.equal(aborted.status, "ABORTED");
    assert.equal(aborted.endMethod, "ABORTED");
    assert.equal(aborted.meta.restarted, true);
    assert.equal(aborted.meta.abortedBy, "w");
    assert.equal(aborted.analysisStatus, "SKIPPED");
    const gp = await db.$queryRaw<{ result: string; endedAt: Date | null }[]>(Prisma.sql`SELECT result::text AS result, "endedAt" FROM game_players WHERE "gameId" = ${aborted.id}`);
    assert.equal(gp[0]!.result, "ABORTED");
    assert.ok(gp[0]!.endedAt);

    // A finished parent: restart creates game 3 and leaves the parent COMPLETED.
    const m2 = continuation(KT, ktFen, 2);
    await completeGame("a", restarted.ref, { rev: 2, moves: m2, clocksMs: [299_000, 298_000], result: "b", method: "resignation", assists: { hints: 0, undos: 0 }, endedAtClient: Date.now() });
    const third = await created("a", legendBody(KT, { reason: "restart", parentGameRef: restarted.ref }));
    assert.equal(third.legend?.seriesNo, 3);
    assert.equal((await gameRow(restarted.ref)).status, "COMPLETED");
  });

  // ── PLAY-4 ──────────────────────────────────────────────────────────────────────────────────────────────────────
  it("FIX-1: PLAY-1 runs in the games.legend.create span; another member completing or checkpointing the game gets 404, never 403 (§11); a forged end is a legend.complete_rejected warning keyed by a ref hash", async () => {
    const made = await call(create, "POST", "/api/games", "a", { body: legendBody(KT), headers: { "Idempotency-Key": randomUUID() } });
    assert.equal(made.res.status, 201, await made.res.clone().text());
    assert.ok(made.spans.includes("games.legend.create"), made.spans.join(","));
    const game = ok(GameCreateResponse).parse(await made.res.json()).data.game;
    const moves = continuation(KT, game.startFen, 2);
    const body = { rev: 2, moves, clocksMs: [299_000, 298_000], result: "b", method: "resignation", assists: { hints: 0, undos: 0 }, endedAtClient: Date.now() };
    // Member B is not a player: 404 (the ref is not confirmed), and A's game is untouched.
    const foreign = await completeGame("b", game.ref, body);
    assert.equal(foreign.res.status, 404, await foreign.res.clone().text());
    const foreignCp = await call(checkpoint, "POST", `/api/games/${game.ref}/checkpoint`, "b", {
      params: { ref: game.ref },
      body: { rev: 2, moves, clocksMs: [299_000, 298_000], assists: { hints: 0, undos: 0 } },
    });
    assert.equal(foreignCp.res.status, 404, await foreignCp.res.clone().text());
    assert.equal((await gameRow(game.ref)).status, "IN_PROGRESS");
    // A forged checkmate claim by the player: 422, and a warning that never carries the ref.
    const forged = await completeGame("a", game.ref, { ...body, result: "w", method: "checkmate" });
    assert.equal(forged.res.status, 422, await forged.res.clone().text());
    const msg = forged.messages.find((m) => m.message === "legend.complete_rejected");
    assert.ok(msg, `legend.complete_rejected captured: ${forged.messages.map((m) => m.message).join(",")}`);
    const tags = (msg.context as { tags: Record<string, string> }).tags;
    assert.match(tags.gameRefHash!, /^[0-9a-f]{12}$/);
    assert.equal(JSON.stringify(msg.context).includes(game.ref), false, "the ref itself is never sent");
  });

  it("complete: found → the reveal, next, ANALYZE_GAME at GAME_ENDED; an idempotent second call answers the same block", async () => {
    const game = await created("b", legendBody(KT));
    const moves = continuation(KT, game.startFen, 7); // 24.Rxd4 cxd4 25.Re7+ Kb6 26.Qxd4+ Kxa5 27.b4+
    assert.equal(moves[0], "d1d4");
    await checkpointMoves("b", game.ref, moves);
    // The member (White) resigns after 27.b4+: the bot (Black) wins by resignation.
    const body = { rev: 7, moves, clocksMs: moves.map((_, i) => 299_000 - i * 1_000), result: "b", method: "resignation", assists: { hints: 0, undos: 0 }, endedAtClient: Date.now() };
    const out = await completeGame("b", game.ref, body);
    assert.equal(out.res.status, 200, await out.res.clone().text());
    const res = ok(CompleteResponse).parse(await out.res.json()).data;
    assert.deepEqual(res.legend, {
      foundLegendMove: true,
      legendMoveSan: "24.Rxd4",
      userFirstSan: "24.Rxd4",
      legendMateMove: null,
      teaserKey: "found",
      next: { slug: BF, title: "D. Byrne vs Fischer" },
    });
    assert.equal(res.analysis.status, "queued");
    const row = await gameRow(game.ref);
    const jobs = await db.$queryRaw<{ priority: number; kind: string }[]>(Prisma.sql`SELECT priority, kind::text AS kind FROM jobs WHERE "dedupeKey" = ${analyzeDedupeKey(row.id)}`);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.priority, JOB_PRIORITY.GAME_ENDED);
    assert.equal(jobs[0]!.kind, "ANALYZE_GAME");
    const replay = await completeGame("b", game.ref, body);
    assert.equal(replay.res.headers.get("Idempotent-Replayed"), "true");
    assert.deepEqual(ok(CompleteResponse).parse(await replay.res.json()).data.legend, res.legend);
    assert.equal(out.after > 0, true); // the follow-ups and the legend_practice_completed event run after the response
  });

  it("complete: a different first move → different; under 6 plies → SKIPPED, no job; the rematch as Black → other_side", async () => {
    const game = await created("b", legendBody(KT, { entry: "home" }));
    const moves = ["f4c1"]; // 24.Qc1 instead of 24.Rxd4
    const out = await completeGame("b", game.ref, { rev: 1, moves, clocksMs: [299_000], result: "b", method: "resignation", assists: { hints: 0, undos: 0 }, endedAtClient: Date.now() });
    assert.equal(out.res.status, 200, await out.res.clone().text());
    const res = ok(CompleteResponse).parse(await out.res.json()).data;
    assert.equal(res.legend?.teaserKey, "different");
    assert.equal(res.legend?.userFirstSan, "24.Qc1");
    assert.equal(res.legend?.legendMoveSan, "24.Rxd4");
    assert.equal(res.analysis.status, "skipped");
    const row = await gameRow(game.ref);
    assert.equal(row.analysisStatus, "SKIPPED");
    const jobs = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM jobs WHERE "dedupeKey" = ${analyzeDedupeKey(row.id)}`);
    assert.equal(jobs[0]!.n, 0);

    const rematch = await created("b", legendBody(KT, { reason: "rematch", parentGameRef: game.ref }));
    assert.deepEqual(rematch.you, { role: "player", color: "b" });
    const m = continuation(KT, ktFen, 2); // the engine (White) plays 24.Rxd4, the member answers cxd4
    const end = await completeGame("b", rematch.ref, { rev: 2, moves: m, clocksMs: [299_000, 298_000], result: "w", method: "resignation", assists: { hints: 0, undos: 0 }, endedAtClient: Date.now() });
    assert.equal(end.res.status, 200, await end.res.clone().text());
    const r2 = ok(CompleteResponse).parse(await end.res.json()).data;
    assert.equal(r2.legend?.teaserKey, "other_side");
    assert.equal(r2.legend?.foundLegendMove, null);
  });

  it("create-game rate limit: the 21st create in 600 s → 429 with Retry-After (the real durable limiter)", async () => {
    const statuses: number[] = [];
    let last: Response | null = null;
    for (let i = 0; i < 21; i++) {
      last = await createGame("a", legendBody(i % 2 === 0 ? OPERA : BF, { reason: "next", entry: "next" }), randomUUID(), { limiter: true });
      statuses.push(last.status);
    }
    assert.deepEqual(statuses, [...Array<number>(20).fill(201), 429]);
    assert.ok(Number(last?.headers.get("Retry-After")) > 0);
  });
});
