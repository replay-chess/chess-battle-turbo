/**
 * The P8 adapter (legend-source) against a real Postgres after `prisma migrate deploy` + `seed:content --apply` (the
 * design legends and their legend positions, written by the product's own content seed):
 *
 * - the practice set is the seeded legend positions, in Phase 8's design order, with Phase 8's planned card fields
 *   and nothing else (no `pgn`, no `legendMove*`), JSON-safe for the Data Cache;
 * - the detail and the play DTO (legend move from the legend game's score, as P8 §6.6 lists it);
 * - unknown, inactive and illegal rows are left out;
 * - POST /api/games (P2's real route) from each practice position with `startLegendBotBody()` writes the start ply,
 *   header, prefix and position card that `getPositionForPlay()` reports, and `metaFromDetail()` (the post-swap
 *   mapping) gives the same meta.
 *
 * Skipped unless TEST_DATABASE_URL is set. A throwaway Docker Postgres ONLY (it creates and deletes its own users,
 * games and positions): never Neon, never production.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Chess } from "chess.js";
import { GameCreateResponse } from "@repo/contracts/http/games";
import { ok } from "@repo/contracts/http/envelope";
import { PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { installTestDeps, noParams, request, viewerFixture } from "../../test/helpers/route-harness";
import { SPOILER_KEYS, startLegendBotBody } from "./legend-play";
import { metaFromDetail } from "./legend-meta";
import {
  readPosition,
  readPositionForPlay,
  readPracticeForPlay,
  readPracticePositions,
} from "./legend-source.read";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url; // lib/prisma (imported by the route) reads it on first use

/** Phase 8's planned card and detail keys (phase-08 plan §7.1). */
const CARD_KEYS = ["availableFrom", "black", "blurb", "event", "fen", "heroSide", "label", "sideToMove", "slug", "tc", "themes", "white", "year"];
const DETAIL_KEYS = [...CARD_KEYS, "ecoCode", "hasExplanation", "legendRefs", "openingName", "prefixSans", "round", "startPly", "title"].sort();

/**
 * The seeded design positions (seed:content `FIXTURE_POSITIONS`) as Phase 8 §6.6 describes them: order, hero side,
 * default time control, theme and the legend's move. Keyed by FEN.
 */
const DESIGN = [
  { key: "kt", fen: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24", hero: "w", tc: [300, 3], theme: "sacrifice", move: "d1d4", san: "Rxd4" },
  { key: "bf", fen: "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17", hero: "b", tc: [300, 3], theme: "sacrifice", move: "g4e6", san: "Be6" },
  { key: "ak", fen: "rnb1k1nr/p2p1ppp/8/1pbN1N1P/4PBP1/3P1Q2/PqP5/R4KR1 w kq - 0 18", hero: "w", tc: [600, 0], theme: "attack", move: "f4d6", san: "Bd6" },
  { key: "ts", fen: "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47", hero: "b", tc: [180, 2], theme: "endgame", move: "f5h3", san: "Bh3" },
  { key: "mo", fen: "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10", hero: "w", tc: [300, 3], theme: "attack", move: "c3b5", san: "Nxb5" },
] as const;

const hasSpoiler = (v: unknown): boolean => JSON.stringify(v).match(new RegExp(`"(${SPOILER_KEYS.join("|")})"`)) !== null;

describe("legend-source: the P8 adapter on today's tables (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  const run = Date.now().toString(36);
  const refByKey = new Map<string, string>();
  let userId = 0n;
  let userRef = "";
  const tempPositions: bigint[] = [];
  let create: { POST?: RouteHandler };

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    for (const d of DESIGN) {
      const row = await db.chessPosition.findUnique({ where: { fen: d.fen }, select: { referenceId: true, isActive: true } });
      assert.ok(row?.isActive, `seed:content position ${d.key} is missing: run db-setup.sh (seed:content --apply)`);
      refByKey.set(d.key, row.referenceId);
    }
    const u = await db.user.create({
      data: {
        googleId: `user_lsint_${run}`,
        email: `lsint-${run}@example.test`,
        name: "Legend Source Int",
        code: `LS${run.slice(-4)}`.toUpperCase(),
        stats: { create: {} },
      },
      select: { id: true, referenceId: true },
    });
    userId = u.id;
    userRef = u.referenceId;
    await db.user.upsert({
      where: { code: "CHESS_BOT_001" },
      create: { code: "CHESS_BOT_001", googleId: "bot_system_user", email: "bot@replaychess.local", name: "Chess Bot" },
      update: {},
    });
    // Rows that must stay out: an inactive copy of the Opera position one move on (legend-linked), and an active
    // legend-linked row whose FEN chess.js rejects.
    const morphy = await db.legend.findUniqueOrThrow({ where: { name: "Paul Morphy" }, select: { id: true } });
    const opera = new Chess(DESIGN[4].fen);
    opera.move("Nxb5");
    for (const [fen, isActive] of [
      [opera.fen(), false],
      ["8/8/8/8/8/8/8/8 w - - 0 1", true],
    ] as const) {
      const p = await db.chessPosition.create({
        data: { fen, sideToMove: "white", whitePlayerName: "Paul Morphy", blackPlayerName: `Int ${run}`, whitePlayerId: morphy.id, isActive, sourceType: "int-test" },
        select: { id: true },
      });
      tempPositions.push(p.id);
    }
    create = (await import("@/app/api/games/route")) as { POST?: RouteHandler };
  });

  after(async () => {
    await db.$executeRawUnsafe(`DELETE FROM idempotency_keys WHERE "userId" = $1`, userId);
    await db.game.deleteMany({ where: { creatorId: userId } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.chessPosition.deleteMany({ where: { id: { in: tempPositions } } });
    await db.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  it("practicePositions: the seeded legend positions in P8's design order, card fields only", async () => {
    const { items, nextCursor } = await readPracticePositions(rawDb(db));
    assert.equal(nextCursor, null);
    assert.ok(items.length >= DESIGN.length && items.length <= 50);
    assert.deepEqual(items.slice(0, DESIGN.length).map((p) => p.slug), DESIGN.map((d) => refByKey.get(d.key)));
    for (const p of items) {
      assert.deepEqual(Object.keys(p).sort(), CARD_KEYS, p.slug);
      assert.equal(hasSpoiler(p), false, `spoiler key in ${p.slug}`);
      assert.deepEqual(JSON.parse(JSON.stringify(p)), p, "JSON-safe for the Data Cache");
      assert.match(p.slug, /^[a-z0-9][a-z0-9-]{0,79}$/);
      assert.doesNotThrow(() => new Chess(p.fen));
    }
    const temp = await db.chessPosition.findMany({ where: { id: { in: tempPositions } }, select: { referenceId: true } });
    for (const t of temp) assert.equal(items.some((p) => p.slug === t.referenceId), false, "inactive or illegal row listed");
  });

  it("cards carry the hero side, theme, default time control and label of each design position", async () => {
    const { items } = await readPracticePositions(rawDb(db));
    for (const [i, d] of DESIGN.entries()) {
      const p = items[i]!;
      assert.equal(p.fen, d.fen);
      assert.equal(p.heroSide, d.hero, d.key);
      assert.equal(p.sideToMove, d.fen.split(" ")[1], d.key);
      assert.deepEqual(p.tc, { initialSeconds: d.tc[0], incrementSeconds: d.tc[1] }, d.key);
      assert.deepEqual(p.themes, [d.theme], d.key);
      assert.equal(p.availableFrom, null);
    }
    const kt = items[0]!;
    assert.equal(kt.white, "Garry Kasparov");
    assert.equal(kt.black, "Veselin Topalov");
    assert.equal(kt.event, "Wijk aan Zee");
    assert.equal(kt.year, 1999);
    assert.equal(kt.label, "Garry Kasparov vs Veselin Topalov, Wijk aan Zee 1999. White to move.");
    assert.equal(items[1]!.label, "Donald Byrne vs Bobby Fischer, Rosenwald Memorial, New York 1956. Black to move.");
  });

  it("getPosition: the public detail (legend refs, prefix, start ply), never a spoiler", async () => {
    const d = await readPosition(rawDb(db), refByKey.get("mo")!);
    assert.ok(d);
    assert.deepEqual(Object.keys(d).sort(), DETAIL_KEYS);
    assert.equal(hasSpoiler(d), false);
    assert.equal(d.startPly, 18);
    assert.equal(d.prefixSans, "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5");
    assert.equal(d.legendRefs.white?.name, "Paul Morphy");
    assert.equal(d.legendRefs.white?.living, false);
    assert.equal(d.legendRefs.black, null);
    const kt = await readPosition(rawDb(db), refByKey.get("kt")!);
    assert.equal(kt?.legendRefs.white?.name, "Garry Kasparov");
    assert.equal(kt?.legendRefs.white?.living, true);
    assert.equal(kt?.legendRefs.black?.name, "Veselin Topalov");
    assert.equal(kt?.startPly, 46);
    // Topalov–Shirov's score starts at the position (SetUp/FEN): no prefix, the game starts at ply 93.
    const ts = await readPosition(rawDb(db), refByKey.get("ts")!);
    assert.equal(ts?.prefixSans, "");
    assert.equal(ts?.startPly, 93);
  });

  it("getPosition / getPositionForPlay: null for an unknown slug, a malformed slug, an inactive row and an illegal FEN", async () => {
    const temp = await db.chessPosition.findMany({ where: { id: { in: tempPositions } }, select: { referenceId: true } });
    for (const slug of ["cnotarealpositionref00000", "Bad Slug!", "", ...temp.map((t) => t.referenceId)]) {
      assert.equal(await readPosition(rawDb(db), slug), null, slug);
      assert.equal(await readPositionForPlay(rawDb(db), slug), null, slug);
    }
  });

  it("getPositionForPlay: the legend's move from the score (server-only), the row id and the game meta", async () => {
    for (const d of DESIGN) {
      const p = await readPositionForPlay(rawDb(db), refByKey.get(d.key)!);
      assert.ok(p, d.key);
      assert.equal(p.legendMoveUci, d.move, d.key);
      assert.equal(p.legendMoveSan, d.san, d.key);
      assert.equal(p.legendMateMove, null);
      const row = await db.chessPosition.findUniqueOrThrow({ where: { referenceId: p.slug }, select: { id: true } });
      assert.equal(BigInt(p.positionId), row.id);
      assert.equal(p.meta.position?.legendSide, d.hero);
      assert.deepEqual(JSON.parse(JSON.stringify(p)), p, "JSON-safe for the Data Cache");
      assert.deepEqual(metaFromDetail(p), p.meta, `metaFromDetail agrees with P2's metaForPosition for ${d.key}`);
    }
    const all = await readPracticeForPlay(rawDb(db));
    assert.deepEqual(all.map((p) => p.slug), (await readPracticePositions(rawDb(db))).items.map((p) => p.slug));
  });

  it("POST /api/games from each practice position writes what getPositionForPlay reports", async () => {
    const viewer = viewerFixture({ id: userId, ref: userRef, user: { name: "Legend Source Int" } });
    const { items } = await readPracticePositions(rawDb(db));
    for (const card of items.slice(0, DESIGN.length)) {
      const play = (await readPositionForPlay(rawDb(db), card.slug))!;
      const body = startLegendBotBody(card.slug, { color: card.heroSide, tc: card.tc, from: "playhub" });
      const t = installTestDeps({ userId: "user_ls", viewer, env: { ROUTE_VALIDATE_RESPONSES: "1" }, clock: Date.now() });
      let res: Response;
      try {
        res = await create.POST!(
          request("/api/games", { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": randomUUID() }, body: JSON.stringify(body) }),
          noParams(),
        );
      } finally {
        t.restore();
      }
      assert.equal(res.status, 201, await res.clone().text());
      const snap = ok(GameCreateResponse).parse(await res.json()).data.game;
      assert.equal(snap.you.role === "player" && snap.you.color, card.heroSide, card.slug);
      const game = await db.game.findUniqueOrThrow({
        where: { referenceId: snap.ref },
        select: { startingFen: true, startPly: true, chessPositionId: true, meta: true, initialTimeSeconds: true, incrementSeconds: true },
      });
      assert.equal(game.startingFen, play.fen);
      assert.equal(game.startPly, play.startPly, card.slug);
      assert.equal(game.chessPositionId, BigInt(play.positionId));
      assert.deepEqual([game.initialTimeSeconds, game.incrementSeconds], [card.tc.initialSeconds, card.tc.incrementSeconds]);
      const meta = game.meta as { header: string; prefixSan: string[]; prefixStartMoveNo: number; position: Record<string, unknown> | null };
      assert.equal(meta.header, play.meta.header, card.slug);
      assert.deepEqual(meta.prefixSan, play.meta.prefixSan, card.slug);
      assert.equal(meta.prefixStartMoveNo, play.meta.prefixStartMoveNo, card.slug);
      assert.equal(play.prefixSans, play.meta.prefixSan.join(" "));
      const { legendSide, ...rest } = meta.position ?? {};
      const { legendSide: heroSide, ...expected } = play.meta.position ?? {};
      assert.deepEqual(rest, expected, card.slug);
      assert.equal(heroSide, card.heroSide);
      // P2's `{kind: "position"}` start labels the white legend when both players are legends (Topalov–Shirov, hero
      // Shirov): P8's LEGEND_BOT writes the hero side. Recorded in the hand-back; everything else is identical.
      const row = await db.chessPosition.findUniqueOrThrow({ where: { referenceId: card.slug }, select: { whitePlayerId: true } });
      assert.equal(legendSide, row.whitePlayerId != null ? "w" : "b", card.slug);
    }
  });
});
