/**
 * API contract of the shared-position routes SP-1…3 (phase-09 plan §7.1, §7.2, §7.5, §8.10, §11.1–§11.3, §12.2
 * `shared-positions.test.ts`) and `POST /api/games {start: {kind: "shared"}}` (§4.7, interface check §0.23), against a
 * real Postgres after `prisma migrate deploy` with the build's realistic data:
 *
 * - the owner is the perf-archive member (`seed/perf-archive.ts`: real CC0 Lichess games, analysed and graded by the
 *   worker's own code); the "viewer's finished game" is one of those reviewed games;
 * - the practice slug is a `seed:content` legend position read through the Phase 8 seam's real reader
 *   (`readPositionForPlay`, the adapter minus Next's data cache, which tsx has no incremental cache for);
 * - the live game is written by P2's own writer (`createLiveGame`); the other members are fresh `users` rows.
 *
 * Every 2xx body parses with the contract schema (and route() validates responses: ROUTE_VALIDATE_RESPONSES=1), every
 * error has the envelope and its code's status. Skipped unless TEST_DATABASE_URL is set (CI: the integration job's
 * Docker Postgres). Throwaway databases only: it refuses any host but a local one.
 */
import nodeModule from "node:module";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

// lib/data/shares.ts and @repo/domain's entry start with `import "server-only"`, which only Next.js resolves.
const STUB = "data:text/javascript,export%20%7B%7D";
if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({
    resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
  });
}

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url; // lib/prisma (imported by the routes) reads it on first use

const KT_FEN = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const PERF_EMAIL = "perf-archive@replaychess.local";

function assertLocal(u: string): void {
  const host = new URL(u).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

// Needs the perf-archive seed (seed/perf-archive.ts --apply). ci.yml writes it after the whole-repo int run, because
// suites that count their own rows go red with it loaded first; that run sets INT_DEFER_SEEDED=1 and the step after the
// seed runs this file by name (ci.yml "Integration tests that need the perf-archive seed").
const DEFERRED = "INT_DEFER_SEEDED=1: runs after the perf-archive seed (ci.yml)";
describe("shared positions SP-1…3: contract (Postgres, real data)", { skip: !url ? "TEST_DATABASE_URL not set" : process.env.INT_DEFER_SEEDED === "1" ? DEFERRED : false }, () => {
  type Who = { id: bigint; ref: string; name: string };
  const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

  let db!: import("@repo/db").PrismaClient;
  let harness!: typeof import("../helpers/route-harness");
  let SP1!: { POST: import("@/lib/api/route").RouteHandler };
  let SP23!: { GET: import("@/lib/api/route").RouteHandler; DELETE: import("@/lib/api/route").RouteHandler };
  let GAMES!: { POST: import("@/lib/api/route").RouteHandler };
  let contracts!: typeof import("@repo/contracts/http/position-share");
  let envelope!: typeof import("@repo/contracts/http/envelope");
  let codes!: typeof import("@repo/contracts/http/codes");

  const users = {} as Record<"owner" | "other" | "cap" | "nonmember" | "rival", Who>;
  let flagOn = true;
  const pages: string[] = [];
  const cdn: string[] = [];
  const restores: (() => void)[] = [];
  let practiceSlug = "";
  let practiceFen = "";
  let practicePositionId = 0n;
  let reviewedGame!: { id: bigint; ref: string; moves: string; opponentName: string };
  let liveGameRef = "";
  const created: string[] = [];

  async function newUser(label: string): Promise<Who> {
    const name = `${label}_${run}`.slice(0, 40);
    const u = await db.user.create({
      data: { googleId: `g_sp_${label}_${run}`, email: `sp-${label}-${run}@example.test`, name, code: `SP${label.slice(0, 3)}${run.slice(-5)}`.toUpperCase() },
      select: { id: true, referenceId: true, name: true },
    });
    return { id: u.id, ref: u.referenceId, name: u.name ?? name };
  }

  function viewerOf(who: Who, overrides: Parameters<typeof harness.viewerFixture>[0] = {}) {
    return harness.viewerFixture({ id: who.id, ref: who.ref, user: { name: who.name, ref: who.ref }, ...overrides });
  }

  async function call(
    handler: import("@/lib/api/route").RouteHandler,
    method: "GET" | "POST" | "DELETE",
    path: string,
    who: Who | null,
    init: { body?: unknown; headers?: Record<string, string>; params?: Record<string, string>; nonMember?: boolean } = {},
  ) {
    const viewer = who ? viewerOf(who, init.nonMember ? { entitlement: { member: false, entitled: false, state: "lapsed", trial: { used: true } } } : {}) : null;
    const t = harness.installTestDeps({
      userId: who ? `user_${who.ref}` : null,
      viewer,
      env: { ROUTE_VALIDATE_RESPONSES: "1" },
      clock: Date.now(),
    });
    try {
      const body = init.body === undefined ? undefined : JSON.stringify(init.body);
      const res = await handler(
        harness.request(path, { method, headers: { "content-type": "application/json", ...init.headers }, body }),
        harness.noParams(init.params ?? {}),
      );
      return { res, recorded: t.recorded };
    } finally {
      t.restore();
    }
  }

  async function runAfter(recorded: { afterTasks: (() => unknown)[] }) {
    const tasks = recorded.afterTasks.splice(0);
    for (const task of tasks) await task();
  }

  const create = (who: Who | null, body: unknown, key: string = randomUUID(), extra: { nonMember?: boolean } = {}) =>
    call(SP1.POST, "POST", "/api/shared-positions", who, { body, headers: { "Idempotency-Key": key }, ...extra });
  const getShare = (code: string) => call(SP23.GET, "GET", `/api/shared-positions/${code}`, null, { params: { code } });
  const revoke = (code: string, who: Who | null) => call(SP23.DELETE, "DELETE", `/api/shared-positions/${code}`, who, { params: { code } });

  async function errorOf(res: Response, status: number, code: string) {
    assert.equal(res.status, status, await res.clone().text());
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const body = envelope.ErrorEnvelope.parse(await res.json());
    assert.equal(body.error.code, code);
    const reason = (body.error.details as { reason?: string } | undefined)?.reason;
    if (code === "conflict") assert.ok((codes.CONFLICT_REASONS as readonly string[]).includes(reason ?? ""), `conflict reason ${reason}`);
    if (code === "gone") assert.ok((codes.GONE_REASONS as readonly string[]).includes(reason ?? ""), `gone reason ${reason}`);
    if (code === "rate_limited" && reason) assert.ok((codes.RATE_LIMIT_REASONS as readonly string[]).includes(reason), `429 reason ${reason}`);
    return body.error;
  }

  async function createdCode(res: Response): Promise<string> {
    assert.equal(res.status, 201, await res.clone().text());
    const data = envelope.ok(contracts.SharePositionCreateData).parse(await res.json()).data;
    assert.match(data.code, /^[0-9a-hjkmnp-tv-z]{8}$/);
    assert.ok(data.url.endsWith(`/s/${data.code}`), data.url);
    assert.equal(res.headers.get("location"), `/api/shared-positions/${data.code}`);
    created.push(data.code);
    return data.code;
  }

  before(async () => {
    assertLocal(url!);
    harness = await import("../helpers/route-harness");
    const { PrismaClient } = await import("@repo/db");
    db = new PrismaClient({ datasourceUrl: url });
    contracts = await import("@repo/contracts/http/position-share");
    envelope = await import("@repo/contracts/http/envelope");
    codes = await import("@repo/contracts/http/codes");
    SP1 = (await import("@/app/api/shared-positions/route")) as never;
    SP23 = (await import("@/app/api/shared-positions/[code]/route")) as never;
    GAMES = (await import("@/app/api/games/route")) as never;
    const shares = await import("@/lib/data/shares.api");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const { readPositionForPlay, readPracticePositions } = await import("@/lib/play/legend-source.read");
    const { prisma } = await import("@/lib/prisma");
    restores.push(shares.setPositionShareFlag(async () => flagOn));
    restores.push(shares.setPositionSharePurger({ page: (tag) => void pages.push(tag), cdn: async (tag) => void cdn.push(tag) }));
    restores.push(shares.setCatalogueReader((slug) => readPositionForPlay(rawDb(prisma), slug)));

    // The perf-archive member and one of its analysed (reviewed) finished games.
    const perf = await db.user.findUnique({ where: { email: PERF_EMAIL }, select: { id: true, referenceId: true, name: true } });
    assert.ok(perf, "the perf-archive seed is loaded (build/phase9/bin/db-setup.sh)");
    users.owner = { id: perf.id, ref: perf.referenceId, name: perf.name ?? "perf_archive" };
    const reviewed = await db.$queryRaw<{ id: bigint; ref: string; moves: string; opponentName: string }[]>`
      SELECT g.id, g."referenceId" AS ref, g.moves, gp."opponentName"
        FROM games g JOIN game_players gp ON gp."gameId" = g.id AND gp."userId" = ${perf.id}
        JOIN game_analyses ga ON ga."gameId" = g.id
       WHERE g.status = 'COMPLETED' AND g."plyCount" >= 40 AND g."startPly" = 0
       ORDER BY g.id LIMIT 1`;
    assert.ok(reviewed[0], "a reviewed finished game of the perf-archive member");
    reviewedGame = reviewed[0];

    users.other = await newUser("other");
    users.cap = await newUser("cap");
    users.nonmember = await newUser("nonmem");
    users.rival = await newUser("rival");

    // A live FRIEND game of the owner (P2's writer).
    const { createLiveGame } = await import("@repo/db/games");
    const live = await createLiveGame(rawDb(db), {
      mode: "FRIEND",
      creatorId: users.owner.id,
      white: { userId: users.owner.id, name: users.owner.name, rating: 1350 },
      black: { userId: users.rival.id, name: users.rival.name, rating: 1300 },
      startingFen: START,
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      status: "IN_PROGRESS",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    liveGameRef = live.ref;

    const practice = await readPracticePositions(rawDb(prisma));
    assert.ok(practice.items.length > 0, "seed:content legend positions are loaded");
    practiceSlug = practice.items[0]!.slug;
    const play = await readPositionForPlay(rawDb(prisma), practiceSlug);
    assert.ok(play);
    practiceFen = play.fen;
    practicePositionId = BigInt(play.positionId);
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    if (db) {
      await db.share.deleteMany({ where: { code: { in: created } } });
      await db.share.deleteMany({ where: { ownerId: { in: [users.other?.id, users.cap?.id, users.nonmember?.id].filter(Boolean) as bigint[] } } });
      if (liveGameRef) await db.game.deleteMany({ where: { referenceId: liveGameRef } });
      await db.game.deleteMany({ where: { creatorId: { in: [users.other?.id, users.cap?.id].filter(Boolean) as bigint[] } } });
      await db.idempotencyKey.deleteMany({ where: { userId: { in: Object.values(users).map((u) => u.id) } } });
      await db.user.deleteMany({ where: { id: { in: [users.other?.id, users.cap?.id, users.nonmember?.id].filter(Boolean) as bigint[] } } });
      await db.$disconnect();
    }
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  it("auth: signed out 401, a non-member 402 with its reason, the flag off 404 (and nothing written)", async () => {
    await errorOf((await create(null, { fen: KT_FEN })).res, 401, "unauthorized");
    const denied = await errorOf((await create(users.nonmember, { fen: KT_FEN }, randomUUID(), { nonMember: true })).res, 402, "subscription_required");
    assert.ok((codes.SUBSCRIPTION_REASONS as readonly string[]).includes((denied.details as { reason: string }).reason));
    flagOn = false;
    try {
      const before = await db.share.count({ where: { ownerId: users.other.id } });
      await errorOf((await create(users.other, { fen: KT_FEN })).res, 404, "not_found");
      assert.equal(await db.share.count({ where: { ownerId: users.other.id } }), before);
    } finally {
      flagOn = true;
    }
  });

  it("validation: an Idempotency-Key is required; exactly one source; sourcePly only with a game", async () => {
    const noKey = await call(SP1.POST, "POST", "/api/shared-positions", users.other, { body: { fen: KT_FEN } });
    await errorOf(noKey.res, 400, "validation_failed");
    await errorOf((await create(users.other, {})).res, 400, "validation_failed");
    await errorOf((await create(users.other, { fen: KT_FEN, positionSlug: practiceSlug })).res, 400, "validation_failed");
    await errorOf((await create(users.other, { fen: KT_FEN, sourcePly: 3 })).res, 400, "validation_failed");
    await errorOf((await create(users.other, { sourceGameRef: reviewedGame.ref })).res, 400, "validation_failed");
  });

  it("from a practice slug (through the P8 seam): title, 'After …', themes and chessPositionId; unknown slug 404", async () => {
    const code = await createdCode((await create(users.other, { positionSlug: practiceSlug, note: "Find what the legend played here." })).res);
    const row = await db.share.findUniqueOrThrow({ where: { code } });
    assert.equal(row.kind, "POSITION");
    assert.equal(row.ownerId, users.other.id);
    assert.equal(row.fen, practiceFen);
    assert.equal(row.chessPositionId, practicePositionId);
    assert.equal(row.gameId, null);
    assert.equal(row.expiresAt, null, "position shares never expire");
    assert.equal(row.imageVersion, 1);
    assert.match(row.title ?? "", /^\S+ vs \S+(, \d{4})?$/);
    assert.match(row.subtitle ?? "", /^After \d+(\.|…)\S+$|^(White|Black) to move$/);
    assert.ok(row.themes.length <= 4);
    assert.equal(row.note, "Find what the legend played here.");

    const pub = envelope.ok(contracts.SharePublic).parse(await (await getShare(code)).res.json()).data;
    assert.equal(pub.positionSlug, practiceSlug, "a practice share's public card names the slug (Play vs Bot by slug)");
    await errorOf((await create(users.other, { positionSlug: "no-such-position-slug" })).res, 404, "not_found");
  });

  it("from a raw FEN: normalised, no title, 'White to move'; illegal FENs are 422 illegal_position", async () => {
    // FenLoose allows the two clock fields to be left out; the stored FEN is complete.
    const code = await createdCode((await create(users.other, { fen: KT_FEN.split(" ").slice(0, 4).join(" ") })).res);
    const row = await db.share.findUniqueOrThrow({ where: { code } });
    assert.equal(row.fen, KT_FEN.split(" ").slice(0, 4).join(" ") + " 0 1");
    assert.equal(row.title, null);
    assert.equal(row.subtitle, "White to move");
    assert.equal(row.chessPositionId, null);
    // Not FEN-shaped at all: the contract refuses it before the rules run.
    await errorOf((await create(users.other, { fen: "not a fen at all" })).res, 400, "validation_failed");
    for (const fen of [
      "8p/8/8/8/8/8/k7/2K5 w - - 0 1", // nine squares on a rank
      "8/8/8/8/8/8/8/K7 w - - 0 1", // no black king
      "4k3/8/8/8/8/8/8/K3R3 w - - 0 1", // the side not to move is in check
      "k6P/8/8/8/8/8/8/K7 w - - 0 1", // a pawn on the last rank
    ]) {
      const e = await errorOf((await create(users.other, { fen })).res, 422, "illegal_position");
      assert.equal(e.message, "This position can't be shared.");
    }
  });

  it("from the viewer's reviewed finished game: 'From {name}'s game' / 'Move n · Side to move'; gameId, ply and colour kept privately", async () => {
    const ply = 21; // 21 plies played (White has made 11 moves): Black to move on move 11
    const code = await createdCode((await create(users.owner, { sourceGameRef: reviewedGame.ref, sourcePly: ply, note: "Find what I missed" })).res);
    const row = await db.share.findUniqueOrThrow({ where: { code } });
    const { Chess } = await import("chess.js");
    const chess = new Chess();
    for (const uci of reviewedGame.moves.split(" ").slice(0, ply)) chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    assert.equal(row.fen, chess.fen());
    assert.equal(row.gameId, reviewedGame.id);
    assert.equal(row.ply, ply);
    assert.match(row.color ?? "", /^[wb]$/);
    assert.equal(row.title, `From ${users.owner.name}'s game`);
    assert.equal(row.subtitle, `Move ${chess.moveNumber()} · Black to move`);

    // SP-2 never returns the game, the ply, the colour or the opponent.
    const res = (await getShare(code)).res;
    const text = await res.clone().text();
    const pub = envelope.ok(contracts.SharePublic).parse(JSON.parse(text)).data;
    assert.deepEqual(
      Object.keys(pub).sort(),
      ["code", "createdAt", "defaultTc", "fen", "imageVersion", "note", "positionSlug", "sharer", "sideToMove", "subtitle", "themes", "title"],
    );
    for (const secret of [reviewedGame.ref, "gameId", "\"ply\"", "\"color\""]) assert.ok(!text.includes(secret), secret);
    if (reviewedGame.opponentName) assert.ok(!text.includes(reviewedGame.opponentName), "the opponent's name");
    assert.deepEqual(pub.sharer, { displayName: users.owner.name, username: null, ref: users.owner.ref });
    assert.deepEqual(pub.defaultTc, { initialSeconds: 300, incrementSeconds: 0 });
    assert.equal(pub.note, "Find what I missed");
    assert.equal(pub.sideToMove, "b");

    await errorOf((await create(users.owner, { sourceGameRef: reviewedGame.ref, sourcePly: 9_99 })).res, 400, "validation_failed");
  });

  it("someone else's game → 403; an unknown game → 404; a live game → 409 live_game", async () => {
    await errorOf((await create(users.other, { sourceGameRef: reviewedGame.ref, sourcePly: 4 })).res, 403, "forbidden");
    await errorOf((await create(users.other, { sourceGameRef: "cnosuchgame000000000000000", sourcePly: 0 })).res, 404, "not_found");
    const live = await errorOf((await create(users.owner, { sourceGameRef: liveGameRef, sourcePly: 0 })).res, 409, "conflict");
    assert.deepEqual(live.details, { reason: "live_game" });
    assert.equal(live.message, "You can share this position after the game ends.");
    // regression: p09-live-game-help-via-fen (verify-1 security F5): while the owner plays a live game, a raw FEN (the
    // live board copied from the screen) and a practice position are refused the same way; nothing is written.
    const before = await db.share.count({ where: { ownerId: users.owner.id } });
    const liveBoard = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    for (const body of [{ fen: liveBoard }, { positionSlug: practiceSlug }]) {
      const err = await errorOf((await create(users.owner, body)).res, 409, "conflict");
      assert.deepEqual(err.details, { reason: "live_game" }, JSON.stringify(body));
    }
    assert.equal(await db.share.count({ where: { ownerId: users.owner.id } }), before);
    // The opponent of a live game is refused too; a member with no live game is not.
    await errorOf((await create(users.rival, { fen: liveBoard })).res, 409, "conflict");
    assert.equal((await create(users.other, { fen: liveBoard })).res.status, 201);
  });

  it("regression: share-title-keeps-name (verify-1 security F4): a game share names its owner only while the owner shows it", async () => {
    const code = await createdCode((await create(users.owner, { sourceGameRef: reviewedGame.ref, sourcePly: 10 })).res);
    const { getSharePublic, getSharedStart } = await import("@repo/domain/shares/getSharePublic");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const read = async () => {
      const r = await getSharePublic(rawDb(db), code);
      assert.equal(r.state, "live");
      return r.state === "live" ? r.share : null!;
    };
    assert.equal((await read()).title, `From ${users.owner.name}'s game`);
    await db.share.update({ where: { code }, data: { showUsername: false } });
    const hidden = await read();
    assert.equal(hidden.sharer, null);
    assert.equal(hidden.title, "From a Replay Chess player's game", "the stored title's name is not shown");
    assert.equal((await getSharedStart(rawDb(db), code))!.title, "From a Replay Chess player's game", "nor at the start of a game from it");
    assert.ok(!JSON.stringify(hidden).includes(users.owner.name), "the name appears nowhere in the projection");
    // The owner's account is removed (shares.ownerId SET NULL): ownerless, the same anonymous title.
    await db.share.update({ where: { code }, data: { showUsername: true, ownerId: null } });
    assert.equal((await read()).title, "From a Replay Chess player's game");
  });

  it("the note is sanitised (URLs, domains, e-mails, phone numbers, zero-width characters, blocklisted words, ≤ 140)", async () => {
    const note = `Look\u200B at www.cheat.com or mail me@evil.example or call +44 7700 900123 — what a shit move ${"x".repeat(300)}`;
    const code = await createdCode((await create(users.other, { fen: KT_FEN, note })).res);
    const row = await db.share.findUniqueOrThrow({ where: { code } });
    assert.ok(row.note);
    assert.ok(row.note.startsWith("Look at or mail or call — what a … move "), row.note);
    assert.equal(Array.from(row.note).length, 140);
    for (const bad of ["www.", "cheat.com", "@", "7700", "shit", "\u200B"]) assert.ok(!row.note.includes(bad), bad);
    // A note that is nothing but a link is stored as null.
    const empty = await createdCode((await create(users.other, { fen: KT_FEN, note: "https://example.com/x" })).res);
    assert.equal((await db.share.findUniqueOrThrow({ where: { code: empty } })).note, null);
  });

  it("idempotency: the same key replays the same code; the same key with another body is 422", async () => {
    const key = randomUUID();
    const first = await create(users.other, { fen: KT_FEN, note: "same" }, key);
    const code = await createdCode(first.res);
    const replay = await create(users.other, { fen: KT_FEN, note: "same" }, key);
    assert.equal(replay.res.status, 201);
    assert.equal(replay.res.headers.get("idempotent-replayed"), "true");
    assert.equal(envelope.ok(contracts.SharePositionCreateData).parse(await replay.res.json()).data.code, code);
    assert.equal(await db.share.count({ where: { ownerId: users.other.id, note: "same" } }), 1);
    await errorOf((await create(users.other, { fen: KT_FEN, note: "different" }, key)).res, 422, "idempotency_key_reused");
  });

  it("SP-2: public-static headers with the per-code tag, no session read, no cookie, no write (no view counter)", async () => {
    const code = await createdCode((await create(users.other, { fen: KT_FEN })).res);
    const before = await db.share.findUniqueOrThrow({ where: { code } });
    const { res, recorded } = await getShare(code);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "public, max-age=0, must-revalidate");
    assert.equal(res.headers.get("vercel-cdn-cache-control"), "public, s-maxage=3600, stale-while-revalidate=86400");
    assert.equal(res.headers.get("vercel-cache-tag"), `shared-positions,share:${code}`);
    assert.equal(res.headers.get("set-cookie"), null);
    assert.equal(recorded.authCalls, 0, "SP-2 never reads the session");
    assert.equal(recorded.viewerCalls, 0);
    const body = await res.json();
    assert.ok(JSON.stringify(body).length <= 1_024, "SP-2 ≤ 1 kB (§9.4)");
    // route() refuses (strict mode) a GET that writes; the row is unchanged as well.
    assert.deepEqual(await db.share.findUniqueOrThrow({ where: { code } }), before);
    await errorOf((await getShare("zzzzzzzz")).res, 404, "not_found");
  });

  it("a review share's code is unknown to SP-2 and SP-3 (kinds never mix)", async () => {
    const review = await db.share.findFirst({ where: { kind: "REVIEW" }, select: { code: true } });
    assert.ok(review, "seed/public-share.ts wrote a review share");
    await errorOf((await getShare(review.code)).res, 404, "not_found");
    await errorOf((await revoke(review.code, users.other)).res, 404, "not_found");
  });

  it("SP-3: owner only (403 for another member, 401 signed out, 404 unknown); revoked → SP-2 410 revoked; purges share:<code>; a repeat is 204", async () => {
    const code = await createdCode((await create(users.other, { fen: KT_FEN })).res);
    await errorOf((await revoke(code, users.cap)).res, 403, "forbidden");
    await errorOf((await revoke(code, null)).res, 401, "unauthorized");
    await errorOf((await revoke("zzzzzzzz", users.other)).res, 404, "not_found");
    assert.equal((await db.share.findUniqueOrThrow({ where: { code } })).revokedAt, null, "a refused revoke changes nothing");

    pages.length = 0;
    cdn.length = 0;
    const { res, recorded } = await revoke(code, users.other);
    assert.equal(res.status, 204);
    assert.deepEqual(pages, [`share:${code}`], "revalidateTag in the request");
    assert.deepEqual(cdn, [], "the CDN purge runs after the response");
    await runAfter(recorded);
    assert.deepEqual(cdn, [`share:${code}`]);
    const revokedAt = (await db.share.findUniqueOrThrow({ where: { code } })).revokedAt;
    assert.ok(revokedAt);

    const gone = await errorOf((await getShare(code)).res, 410, "gone");
    assert.deepEqual(gone.details, { reason: "revoked" });
    // Natural idempotency: 204 again, the first time kept.
    assert.equal((await revoke(code, users.other)).res.status, 204);
    assert.deepEqual((await db.share.findUniqueOrThrow({ where: { code } })).revokedAt, revokedAt);
    // A lapsed owner may still stop sharing (SP-3 is `user`, not `member`).
    const code2 = await createdCode((await create(users.other, { fen: KT_FEN })).res);
    const lapsed = await call(SP23.DELETE, "DELETE", `/api/shared-positions/${code2}`, users.other, { params: { code: code2 }, nonMember: true });
    assert.equal(lapsed.res.status, 204);
  });

  it("the 21st create in 24 h is 429 share_daily_limit, durable: it survives emptying rate_limit_buckets and revoking", async () => {
    for (let i = 0; i < 20; i++) await createdCode((await create(users.cap, { fen: KT_FEN, note: `n${i}` })).res);
    const first = await errorOf((await create(users.cap, { fen: KT_FEN })).res, 429, "rate_limited");
    assert.deepEqual(first.details, { window: "day", reason: "share_daily_limit" });
    assert.ok((first.retryAfterSec ?? 0) > 86_000 && (first.retryAfterSec ?? 0) <= 86_400, `retryAfterSec ${first.retryAfterSec}`);
    assert.equal(first.message, "You've shared 20 positions today. Try again tomorrow.");
    await db.$executeRaw`DELETE FROM rate_limit_buckets`;
    const one = await db.share.findFirstOrThrow({ where: { ownerId: users.cap.id }, select: { code: true } });
    assert.equal((await revoke(one.code, users.cap)).res.status, 204);
    await errorOf((await create(users.cap, { fen: KT_FEN })).res, 429, "rate_limited");
    assert.equal(await db.share.count({ where: { ownerId: users.cap.id, kind: "POSITION" } }), 20);
  });

  it("parallel creates at the cap never pass it (the per-owner lock)", async () => {
    const racer = await newUser("racer");
    try {
      for (let i = 0; i < 18; i++) await createdCode((await create(racer, { fen: KT_FEN, note: `r${i}` })).res);
      const results = await Promise.all(Array.from({ length: 5 }, (_, i) => create(racer, { fen: KT_FEN, note: `p${i}` })));
      const statuses = results.map((r) => r.res.status).sort();
      assert.deepEqual(statuses, [201, 201, 429, 429, 429]);
      assert.equal(await db.share.count({ where: { ownerId: racer.id } }), 20);
    } finally {
      await db.share.deleteMany({ where: { ownerId: racer.id } });
      await db.idempotencyKey.deleteMany({ where: { userId: racer.id } });
      await db.user.delete({ where: { id: racer.id } });
    }
  });

  it("POST /api/games {start: {kind: 'shared'}}: a bot game from the share's FEN; a practice share keeps its position; revoked → 404", async () => {
    const play = (code: string) =>
      call(GAMES.POST, "POST", "/api/games", users.other, {
        body: { mode: "BOT", start: { kind: "shared", code }, color: "auto", botElo: 1200, tc: { initialSeconds: 300, incrementSeconds: 0 } },
        headers: { "Idempotency-Key": randomUUID() },
      });
    const fenCode = await createdCode((await create(users.other, { fen: KT_FEN })).res);
    const a = await play(fenCode);
    assert.equal(a.res.status, 201, await a.res.clone().text());
    const ref = ((await a.res.json()) as { data: { game: { ref: string } } }).data.game.ref;
    const g = await db.game.findUniqueOrThrow({ where: { referenceId: ref }, select: { startingFen: true, mode: true, chessPositionId: true, meta: true, whitePlayerId: true } });
    assert.equal(g.startingFen, KT_FEN);
    assert.equal(g.mode, "BOT");
    assert.equal(g.chessPositionId, null);
    assert.equal(g.whitePlayerId, users.other.id, "auto: the side to move (White) plays");
    assert.equal((g.meta as { header: string }).header, "Shared position");

    const practiceCode = await createdCode((await create(users.other, { positionSlug: practiceSlug })).res);
    const b = await play(practiceCode);
    assert.equal(b.res.status, 201, await b.res.clone().text());
    const refB = ((await b.res.json()) as { data: { game: { ref: string } } }).data.game.ref;
    const gb = await db.game.findUniqueOrThrow({ where: { referenceId: refB }, select: { startingFen: true, chessPositionId: true, meta: true } });
    assert.equal(gb.startingFen, practiceFen);
    assert.equal(gb.chessPositionId, practicePositionId, "a practice share starts from its catalogue position");
    assert.ok(((gb.meta as { header: string }).header ?? "").length > 0);

    assert.equal((await revoke(fenCode, users.other)).res.status, 204);
    const gone = await play(fenCode);
    await errorOf(gone.res, 404, "not_found");
    await errorOf((await play("zzzzzzzz")).res, 404, "not_found");
  });
});
