// The P11 catalogue adapter on a real Postgres (phase-11 plan §6.3, §9.3, §12.2 "0 DB statements with warm loaders";
// build plan WP0-DATA): the six P8-named loaders read the seeded legends, legend positions and the 3,641 openings of
// `prisma/seed.ts` + `prisma/opening-seed.ts`, through Next's real Data Cache (test/helpers/next-data-cache.ts): one
// statement per volume on a miss, 0 statements on the second call, a tag revalidation re-reads, and no DTO carries a
// PGN or a move after the position.
//
// The design legends and their five legend positions (real game scores) come from the product's content seed
// (`pnpm --filter @repo/db seed:content -- --apply`, fixtures source, loopback target), which the ci.yml integration job
// runs before the suites. When the legends are missing (a fresh local database) the test runs that seed once against the
// same database; the seed refuses a database with more than 60 users, so seed it before the other suites add theirs.
// Everything else is read only.
//
// Skipped unless TEST_DATABASE_URL is set. Local Postgres only (the host is checked).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as nodeModule from "node:module";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { countQueries } from "../../test/helpers/query-counter";
import { installNextDataCache, type InstalledDataCache } from "../../test/helpers/next-data-cache";

// The adapter starts with `import "server-only"`, which only Next.js resolves. Stub it first.
const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});

const url = process.env.TEST_DATABASE_URL;
if (url) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: local Postgres only`);
  process.env.DATABASE_URL = url;
}

const KT_FEN = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";
const SPOILER_KEYS = ["pgn", "legendMoveUci", "legendMoveSan", "legendMateMove", "explanation", "id"];

type Catalog = typeof import("./p11-catalog-source.server");
type Prisma = typeof import("@/lib/prisma").prisma;

function keysDeep(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => keysDeep(v, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      keysDeep(v, out);
    }
  }
  return out;
}

describe("P11 catalogue adapter (Postgres, real Data Cache)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let cat: Catalog;
  let db: Prisma;
  let cache: InstalledDataCache;

  before(async () => {
    cache = installNextDataCache();
    cat = await import("./p11-catalog-source.server");
    db = (await import("@/lib/prisma")).prisma;
    if ((await db.legend.count({ where: { name: "Garry Kasparov", isVisible: true } })) === 0) {
      const repo = path.resolve(import.meta.dirname, "..", "..", "..", "..");
      execFileSync("pnpm", ["--filter", "@repo/db", "seed:content", "--", "--apply"], {
        cwd: repo,
        env: { ...process.env, DIRECT_URL: url, DATABASE_URL: url },
        stdio: "ignore",
        timeout: 180_000,
      });
    }
  });
  after(async () => {
    cache?.uninstall();
    await db?.$disconnect();
  });

  it("getLegendCards: the visible, active legends of the seed with P8 slugs, counts and a play slug", async () => {
    const first = await countQueries(() => cat.getLegendCards());
    assert.equal(first.statements, 2, "a cold call reads the legends volume and the positions volume, one statement each");
    const cards = first.result;
    const visible = await db.legend.findMany({ where: { isActive: true, isVisible: true }, select: { referenceId: true, name: true } });
    assert.ok(visible.length > 0, "the seed has visible legends");
    assert.deepEqual(cards.map((c) => c.ref).sort(), visible.map((l) => l.referenceId).sort());
    const kasparov = cards.find((c) => c.name === "Garry Kasparov");
    assert.ok(kasparov, "the seed's Kasparov");
    assert.equal(kasparov.slug, "garry-kasparov");
    assert.equal(kasparov.initials, "GK");
    assert.equal(kasparov.living, true);
    assert.equal(kasparov.eraKey, "modern");
    const ktCount = await db.chessPosition.count({
      where: { isActive: true, OR: [{ whiteLegend: { referenceId: kasparov.ref } }, { blackLegend: { referenceId: kasparov.ref } }] },
    });
    assert.equal(kasparov.positionsCount, ktCount);
    assert.ok(kasparov.playSlug, "Kasparov plays White in a seeded legend position");
    const morphy = cards.find((c) => c.name === "Paul Morphy");
    assert.equal(morphy?.years, "1837–1884");
    assert.equal(morphy?.living, false);
    assert.deepEqual(
      cards.map((c) => c.eraKey),
      [...cards.map((c) => c.eraKey)].sort((a, b) => ["romantic", "classical", "soviet", "modern"].indexOf(a!) - ["romantic", "classical", "soviet", "modern"].indexOf(b!)),
      "P8 display order: era first",
    );

    const second = await countQueries(() => cat.getLegendCards());
    assert.equal(second.statements, 0, "0 statements on a Data Cache hit");
    assert.deepEqual(second.result, cards, "the cached value survives the JSON round trip unchanged");
  });

  it("listPracticePositions / getPosition: featured legend positions, no spoilers, 23…Qd6 for Kasparov–Topalov", async () => {
    const practice = await cat.listPracticePositions();
    const featured = await db.chessPosition.findMany({
      where: { isActive: true, featured: true, OR: [{ whitePlayerId: { not: null } }, { blackPlayerId: { not: null } }] },
      select: { referenceId: true },
    });
    assert.ok(practice.length > 0 && practice.length <= cat.PRACTICE_SET_MAX);
    assert.deepEqual(practice.map((p) => p.ref).sort(), featured.map((p) => p.referenceId).sort().slice(0, cat.PRACTICE_SET_MAX));
    for (const key of SPOILER_KEYS) assert.ok(!keysDeep(practice).has(key), `no ${key} in a card`);

    const kt = practice.find((p) => p.fen === KT_FEN);
    assert.ok(kt, "the seed's Kasparov–Topalov position is in the practice set");
    assert.equal(kt.white, "Garry Kasparov");
    assert.equal(kt.black, "Veselin Topalov");
    assert.equal(kt.year, 1999);
    assert.equal(kt.sideToMove, "w");
    assert.match(kt.label, /^Garry Kasparov vs Veselin Topalov, .*1999\. White to move\.$/);

    const detail = await cat.getPosition(kt.slug);
    assert.ok(detail);
    assert.deepEqual(await cat.getPosition(kt.ref), detail, "the referenceId resolves to the same position");
    assert.equal(cat.lastMoveLabel(detail), "23…Qd6");
    assert.equal(cat.catalogHref.position(detail), `/position/${kt.ref}`, "today's play URL");
    assert.equal(detail.startPly, 46);
    assert.equal(detail.prefixSans.split(" ").length, 46);
    assert.ok(detail.prefixSans.endsWith("exd5 Qd6"), "the prefix ends at the position");
    assert.equal(detail.legendRefs.white?.name, "Garry Kasparov");
    assert.equal(detail.legendRefs.black?.name, "Veselin Topalov");
    for (const key of SPOILER_KEYS) assert.ok(!keysDeep(detail).has(key), `no ${key} in the detail`);
    const row = await db.chessPosition.findUniqueOrThrow({ where: { referenceId: kt.ref }, select: { pgn: true } });
    assert.ok(row.pgn?.includes("Rxd4"), "the stored game continues past the position…");
    assert.ok(!detail.prefixSans.includes("Rxd4 cxd4"), "…but the DTO never shows 24.Rxd4");

    assert.equal(await cat.getPosition("no-such-position"), null);
    const warm = await countQueries(async () => [await cat.listPracticePositions(), await cat.getPosition(kt.slug)]);
    assert.equal(warm.statements, 0);
  });

  it("getLegendDetail: by slug or referenceId, with the legend's positions; hidden or unknown → null", async () => {
    const cards = await cat.getLegendCards();
    const card = cards.find((c) => c.positionsCount > 0)!;
    const bySlug = await cat.getLegendDetail(card.slug);
    assert.ok(bySlug);
    assert.deepEqual(await cat.getLegendDetail(card.ref), bySlug);
    assert.equal(bySlug.positions.length, card.positionsCount);
    assert.equal(await cat.getLegendDetail("nobody"), null);
    const hidden = await db.legend.findFirst({ where: { isVisible: false }, select: { referenceId: true } });
    if (hidden) assert.equal(await cat.getLegendDetail(hidden.referenceId), null, "an invisible legend is not public");
    assert.equal((await countQueries(() => cat.getLegendDetail(card.slug))).statements, 0);
  });

  it("searchOpenings: P8 scoring over the seeded openings; ECO, name and move queries; ≤ 48; 0 statements warm", async () => {
    const cold = await countQueries(() => cat.searchOpenings("Sicilian"));
    // fix-r4: one statement fills the slug index and the five letter volumes (it was six, one per entry).
    assert.equal(cold.statements, 1, "cold: one statement over the openings fills the slug index and the five letter volumes");
    const sicilian = cold.result;
    assert.ok(sicilian.length > 0 && sicilian.length <= cat.OPENING_SEARCH_MAX);
    assert.ok(sicilian.every((o) => o.name.toLowerCase().includes("sicilian")));
    assert.equal(new Set(sicilian.map((o) => o.slug)).size, sicilian.length, "slugs are unique");
    assert.match(sicilian[0]!.name, /^Sicilian/, "a name that starts with the query ranks first");

    const c50 = await cat.searchOpenings("c50");
    const c50Rows = await db.opening.count({ where: { isActive: true, eco: "C50" } });
    assert.ok(c50Rows > 0);
    assert.ok(c50.slice(0, Math.min(c50Rows, 48)).every((o) => o.eco === "C50"), "exact ECO matches lead");

    const moves = await cat.searchOpenings("1. e4 e5 2. Nf3 Nc6 3. Bc4");
    assert.ok(moves.length > 0);
    assert.ok(moves.every((o) => o.line.startsWith("1.e4 e5 2.Nf3 Nc6 3.Bc4")), "a move prefix matches the line");

    assert.deepEqual(await cat.searchOpenings("zzzz-no-opening"), []);
    const warm = await countQueries(() => cat.searchOpenings("queen's gambit"));
    assert.equal(warm.statements, 0, "warm volumes: searching costs no statement");
    assert.ok(warm.result.length > 0);
  });

  it("getOpeningDetail: by slug or referenceId, with plies replayed to the stored FEN", async () => {
    const [card] = await cat.searchOpenings("Italian Game");
    assert.ok(card);
    const detail = await cat.getOpeningDetail(card.slug);
    assert.ok(detail);
    assert.deepEqual(await cat.getOpeningDetail(card.ref), detail);
    const row = await db.opening.findUniqueOrThrow({ where: { referenceId: card.ref }, select: { fen: true, eco: true, name: true, moveCount: true } });
    assert.equal(detail.fen, row.fen);
    assert.equal(detail.eco, row.eco);
    assert.equal(detail.family, row.eco.charAt(0).toLowerCase());
    assert.equal(detail.plies.san.length, row.moveCount);
    assert.equal(detail.plies.fens.at(-1)?.split(" ").slice(0, 4).join(" "), row.fen.split(" ").slice(0, 4).join(" "));
    assert.equal(await cat.getOpeningDetail("no-such-opening"), null);
    assert.equal((await countQueries(() => cat.getOpeningDetail(card.slug))).statements, 0);
  });

  it("every volume stays far below the Data Cache entry limit (P8 §8.10: < 1.5 MB)", async () => {
    const sizes = await cat.catalogVolumeSizes();
    for (const [name, bytes] of Object.entries(sizes)) assert.ok(bytes < 1_500_000, `${name}: ${bytes} B`);
    const openings = Object.entries(sizes).filter(([k]) => k.startsWith("openings:"));
    assert.equal(openings.length, 5);
  });

  it("revalidateTag('positions') makes the next read go back to Postgres; other tags leave it cached", async () => {
    await cat.listPracticePositions();
    await cache.revalidateTag("openings");
    assert.equal((await countQueries(() => cat.listPracticePositions())).statements, 0, "an openings purge leaves positions cached");
    await cache.revalidateTag("positions");
    assert.equal((await countQueries(() => cat.listPracticePositions())).statements, 1, "a positions purge re-reads the volume");
    assert.equal((await countQueries(() => cat.listPracticePositions())).statements, 0);
  });
});
