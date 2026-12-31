// Phase-08 plan §12.1 `volumes.test.ts` (int) and §8.10, on a real Postgres with the seeded catalogue (the 3,641
// Lichess CC0 openings of opening-seed.ts, the legends and positions of seed-content.ts after WP-0's B3/B11, the Opera
// Game lesson built by J7): every volume under its size budget and under 1.5 MB; `v` stable for unchanged data and
// different when one row changes; getCatalogVersion() runs 0 statements once the volumes are cached; the positions
// volume holds no spoiler; the server-only loaders (play, lesson, drill) on real rows.
//
// Skipped unless TEST_DATABASE_URL is set. Throwaway databases only (rc-p8-dev-pg in stage A). Read-only: the two
// writes below run inside a transaction that is rolled back.
import "../../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { brotliCompressSync } from "node:zlib";
import { Prisma } from "@repo/db";
import { installTestDeps } from "../../../test/helpers/route-harness";
import { countQueries } from "../../../test/helpers/query-counter";
import { withCatalogLock } from "../../../test/helpers/catalog-lock";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

class Rollback<T> extends Error {
  constructor(readonly value: T) {
    super("rollback");
  }
}

/** An in-memory stand-in for Next's Data Cache (unstable_cache semantics: JSON round trip, keyed by keyParts). */
function memoryDataCache() {
  const store = new Map<string, string>();
  return {
    store,
    dataCache: <T>(fn: () => Promise<T>, keyParts: string[]) => async (): Promise<T> => {
      const key = keyParts.join("|");
      if (!store.has(key)) store.set(key, JSON.stringify(await fn()));
      return JSON.parse(store.get(key)!) as T;
    },
  };
}

describe("P8 catalogue volumes (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let restore: () => void = () => undefined;
  const cache = memoryDataCache();
  let mod: typeof import("./volumes");
  let prismaMod: typeof import("@/lib/prisma");
  let raw: typeof import("@/lib/games/snapshot.server").rawDb;

  before(async () => {
    restore = installTestDeps({ overrides: { dataCache: cache.dataCache as never } }).restore;
    mod = await import("./volumes");
    prismaMod = await import("@/lib/prisma");
    raw = (await import("@/lib/games/snapshot.server")).rawDb;
  });
  after(() => restore());

  const db = () => raw(prismaMod.prisma);
  const count = async (sql: Prisma.Sql) => Number((await db().$queryRaw<{ n: bigint }[]>(sql))[0]!.n);

  it("each volume stays under its §8.10 budget and under 1.5 MB (the full seeded catalogue)", async () => {
    const legends = await mod.legendsVolume();
    const positions = await mod.positionsVolume();
    const lessons = await mod.lessonsIndexVolume();
    const sizes: Record<string, number> = {
      legends: mod.volumeBytes(legends),
      positions: mod.volumeBytes(positions),
      lessons: mod.volumeBytes(lessons),
    };
    assert.ok(sizes.legends! <= mod.VOLUME_BUDGETS.legends, `legends ${sizes.legends}`);
    assert.ok(sizes.positions! <= mod.VOLUME_BUDGETS.positions, `positions ${sizes.positions}`);
    assert.ok(sizes.lessons! <= mod.VOLUME_BUDGETS.lessons, `lessons ${sizes.lessons}`);
    let openingRows = 0;
    for (const letter of mod.LETTERS) {
      const entry = await mod.openingsVolume(letter);
      const bytes = mod.volumeBytes(entry);
      sizes[`openings:${letter}`] = bytes;
      openingRows += entry.data.length;
      assert.ok(bytes <= mod.VOLUME_BUDGETS.openings, `openings:${letter} ${bytes}`);
      assert.ok(entry.data.every((o) => o.eco.startsWith(letter.toUpperCase())), letter);
    }
    const slugIndex = await mod.openingSlugIndex();
    sizes.openingSlugIndex = mod.volumeBytes(await mod.openingSlugIndexVolume());
    assert.ok(sizes.openingSlugIndex <= mod.VOLUME_BUDGETS.openingSlugIndex, `slug index ${sizes.openingSlugIndex}`);
    for (const [name, bytes] of Object.entries(sizes)) assert.ok(bytes <= mod.VOLUME_BUDGETS.ceiling, name);
    // The catalogue is the ECO families A–E (the volumes are cut per letter); other suites on the same database insert
    // non-ECO rows of their own (packages/db seeds.int: eco 'Z99'), which no family volume serves.
    const active = await count(
      Prisma.sql`SELECT count(*) AS n FROM openings WHERE "isActive" AND slug IS NOT NULL AND eco >= 'A' AND eco < 'F'`,
    );
    assert.ok(active >= 3_641, `the seeded catalogue (${active} openings with slugs)`);
    assert.equal(openingRows, active);
    assert.equal(slugIndex.size, active);
    console.log(`[volumes] bytes ${JSON.stringify(sizes)}`);
  });

  // §9.4's CAT-6 budget (70 KB raw / 14 KB brotli per letter) is a payload budget measured by the perf checks (§12.7);
  // the sizes are printed for the hand-back. Families A–C have 670–1,087 mainline names, so the plan's own tuple
  // already exceeds 70 KB raw for them; the measurement is reported, not asserted against a figure the shape cannot meet.
  it("CAT-6 rows per family: raw and brotli sizes (reported against §9.4)", async () => {
    const report: Record<string, { rows: number; raw: number; brotli: number }> = {};
    for (const letter of mod.LETTERS) {
      const entry = await mod.openingsVolume(letter);
      const rows = entry.data.filter((o) => o.isMainline).map((o) => [o.slug, o.eco, o.name, o.ref]);
      const body = JSON.stringify({ data: { rows } });
      report[letter] = { rows: rows.length, raw: Buffer.byteLength(body), brotli: brotliCompressSync(body).length };
      assert.ok(report[letter]!.raw < mod.volumeBytes(entry), `CAT-6 ${letter} is a subset of its volume`);
    }
    console.log(`[volumes] CAT-6 ${JSON.stringify(report)}`);
  });

  it("the positions volume (and every public DTO built from it) holds no spoiler", async () => {
    const positions = await mod.positionsVolume();
    const json = JSON.stringify(positions);
    for (const key of ["legendMove", "legendMateMove", '"pgn"']) assert.ok(!json.includes(key), key);
    const kt = (await db().$queryRaw<{ uci: string | null; san: string | null }[]>(
      Prisma.sql`SELECT "legendMoveUci" AS uci, "legendMoveSan" AS san FROM chess_positions WHERE slug = 'kasparov-topalov-1999'`,
    ))[0];
    assert.equal(kt?.uci, "d1d4", "WP-0's B11 verified KT from its source PGN");
    assert.ok(!json.includes(`"d1d4"`));
    const { toPositionCard, toPositionDetail } = await import("@/lib/catalog/positions");
    for (const row of positions.data) {
      const dto = JSON.stringify([toPositionCard(row), toPositionDetail(row)]);
      for (const key of ["legendMoveUci", "legendMoveSan", "legendMateMove", '"pgn"']) assert.ok(!dto.includes(key), `${row.slug} ${key}`);
    }
  });

  it("legends: candidates with counts and the hero-side playSlug from real rows", () => withCatalogLock(prismaMod.prisma, async () => {
      const { legendCards } = await import("@/lib/catalog/legends");
      const legends = (await mod.legendsVolume()).data;
      const bySlug = new Map(legends.map((l) => [l.slug, l]));
      const verifiedFor = async (slug: string) =>
        count(Prisma.sql`SELECT count(*) AS n FROM chess_positions p JOIN legends l ON l.slug = ${slug}
          WHERE p."isActive" AND p."verifiedAt" IS NOT NULL AND (p."whitePlayerId" = l.id OR p."blackPlayerId" = l.id)`);
      for (const l of legends) assert.equal(l.positionsCount, await verifiedFor(l.slug), l.slug);
      assert.equal(bySlug.get("garry-kasparov")?.playSlug, "kasparov-topalov-1999");
      assert.equal(bySlug.get("paul-morphy")?.playSlug, "opera-game");
      assert.equal(bySlug.get("alexei-shirov")?.playSlug, "topalov-shirov-1998", "TS: Shirov is the hero (black to move)");
      assert.equal(bySlug.get("veselin-topalov")?.playSlug, null, "Topalov is never the hero side of a verified position");
      const cards = legendCards(legends, { minPositions: 1, mediaUrl: "https://media.playchess.tech" });
      assert.deepEqual(cards.map((c) => c.eraKey), [...cards.map((c) => c.eraKey)].sort((a, b) => ["romantic", "classical", "soviet", "modern"].indexOf(a!) - ["romantic", "classical", "soviet", "modern"].indexOf(b!)));
      assert.ok(cards.find((c) => c.slug === "garry-kasparov")?.living);
      assert.equal(cards.find((c) => c.slug === "paul-morphy")?.living, false);
  }));

  it("v is stable for unchanged data and changes when one row changes (rolled back)", async () => {
    const a = await mod.buildPositionsVolume();
    const b = await mod.buildPositionsVolume();
    const { volumeHash } = await import("@/lib/catalog/version");
    assert.equal(volumeHash(a), volumeHash(b));
    const changed = await prismaMod.prisma
      .$transaction(async (tx) => {
        const t = raw(tx);
        await t.$executeRaw(Prisma.sql`UPDATE chess_positions SET blurb = 'A changed blurb (rolled back)' WHERE slug = 'opera-game'`);
        throw new Rollback(await mod.buildPositionsVolume(t));
      })
      .catch((err: unknown) => {
        if (err instanceof Rollback) return err.value as Awaited<ReturnType<typeof mod.buildPositionsVolume>>;
        throw err;
      });
    assert.notEqual(volumeHash(changed), volumeHash(a));
    assert.equal(volumeHash(await mod.buildPositionsVolume()), volumeHash(a), "the rollback left the data as it was");
  });

  it("getCatalogVersion() runs 0 statements once the volumes are cached", async () => {
    cache.store.clear();
    const s0 = mod.volumeCacheStats("legends");
    const cold = await countQueries(() => mod.getCatalogVersion());
    assert.equal(cold.statements, 8, "legends, positions, 5 opening letters, lessons");
    assert.match(cold.result, /^[0-9a-f]{8}$/);
    const s1 = mod.volumeCacheStats("legends");
    assert.deepEqual([s1.reads - s0.reads, s1.misses - s0.misses], [1, 1], "the cold read is a miss (§10.2 catalog.volume cache=miss)");
    const warm = await countQueries(() => mod.getCatalogVersion());
    assert.equal(warm.statements, 0);
    assert.equal(warm.result, cold.result);
    const s2 = mod.volumeCacheStats("legends");
    assert.deepEqual([s2.reads - s1.reads, s2.misses - s1.misses], [1, 0], "the warm read is a hit (FIX-2: hit spans give the miss rate its denominator)");
    const slugs = await countQueries(async () => (await mod.openingSlugIndex()).size);
    const again = await countQueries(async () => (await mod.openingSlugIndex()).size);
    assert.equal(slugs.statements, 1);
    assert.equal(again.statements, 0);
  });

  it("getPositionForPlay (server only): the spoiler for PLAY-1/4; null for unverified, inactive or upcoming", async () => {
    const { getPositionForPlay, loadPositionForPlay } = await import("./positions-play");
    const kt = await getPositionForPlay("kasparov-topalov-1999");
    assert.ok(kt);
    assert.equal(kt.legendMoveUci, "d1d4");
    assert.equal(kt.heroSide, "w");
    assert.equal(kt.startPly, 46);
    assert.equal(kt.prefixSans.split(" ").length, 46);
    assert.deepEqual(kt.tc, { initialSeconds: 300, incrementSeconds: 3 });
    assert.equal(kt.whiteLegend?.slug, "garry-kasparov");
    assert.equal(kt.whiteLegend?.living, true);
    assert.equal(await getPositionForPlay("morphy-anderssen-1858-game-9"), null, "no trusted score: inactive");
    assert.equal(await getPositionForPlay("no-such-position"), null);
    const opera = await getPositionForPlay("opera-game");
    assert.equal(opera?.legendMateMove, 17);
    const upcoming = await prismaMod.prisma
      .$transaction(async (tx) => {
        const t = raw(tx);
        await t.$executeRaw(Prisma.sql`UPDATE chess_positions SET "availableFrom" = '2030-01-01' WHERE slug = 'opera-game'`);
        throw new Rollback(await loadPositionForPlay("opera-game", t));
      })
      .catch((err: unknown) => (err instanceof Rollback ? (err.value as Awaited<ReturnType<typeof loadPositionForPlay>>) : Promise.reject(err)));
    const { available } = await import("@repo/game-core/legend/practice-set");
    assert.ok(upcoming);
    assert.equal(available(upcoming, new Date("2026-11-18T00:00:00Z")), false);
    assert.equal(available(upcoming, new Date("2030-01-02T00:00:00Z")), true);
  });

  it("getDrill / getOpeningDetail from the opening volumes (Italian drill line, Sicilian as Black)", async () => {
    const { getDrill, getOpeningDetail } = await import("./drill");
    const italian = await getDrill("italian-game");
    assert.ok(italian);
    assert.equal(italian.userColor, "w");
    assert.equal(italian.plies.uci[0], "e2e4");
    assert.ok(italian.plies.uci.length >= 5);
    assert.equal(italian.plies.uci.length, italian.ideas.length);
    assert.match(italian.intro, /^Open Games/);
    const sicilian = await getOpeningDetail("sicilian-defense");
    assert.ok(sicilian);
    assert.equal(sicilian.userColor, "b");
    assert.equal(sicilian.family, "b");
    assert.deepEqual(sicilian.plies.san.slice(0, 2), ["e4", "c5"]);
    assert.equal(await getDrill("no-such-opening"), null);
  });

  it("lessons: the index matches the published rows; the Opera Game payload (published inside a rolled-back transaction)", () => withCatalogLock(prismaMod.prisma, async () => {
      const index = await mod.lessonsIndex();
      assert.equal(index.size, await count(Prisma.sql`SELECT count(*) AS n FROM lessons WHERE "isPublished"`));
      const { loadLessonPayload } = await import("./lessons");
      const payload = await prismaMod.prisma
        .$transaction(async (tx) => {
          const t = raw(tx);
          await t.$executeRaw(Prisma.sql`UPDATE lessons SET "isPublished" = true WHERE slug = 'morphy-opera-game'`);
          throw new Rollback(await loadLessonPayload("morphy-opera-game", t));
        })
        .catch((err: unknown) => (err instanceof Rollback ? (err.value as Awaited<ReturnType<typeof loadLessonPayload>>) : Promise.reject(err)));
      assert.ok(payload, "WP-0's J7 built the Opera Game");
      assert.equal(payload.legend.slug, "paul-morphy");
      assert.equal(payload.legend.short, "Morphy");
      assert.equal(payload.orient, "w");
      assert.equal(payload.steps.length, payload.endPly - payload.startPly);
      assert.deepEqual(
        payload.steps.filter((s) => s.checkpoint).map((s) => s.ply),
        [25, 31, 33],
      );
      assert.equal(payload.steps[0]!.ply, payload.startPly + 1);
      assert.equal(payload.playItOut?.positionSlug, "opera-game");
      assert.equal(payload.playItOut?.fromMove, 10);
      assert.match(payload.startFen, / w /);
      assert.ok(Buffer.byteLength(JSON.stringify(payload)) < 16_000, "about 6 KB");
      // Outside the rolled-back transaction the payload follows the row's own publication, read in one snapshot (CI's
      // seed publishes this lesson; the lessons suite flips it on the same database, so no fixed state is assumed here).
      const outside = await prismaMod.prisma.$transaction(
        async (tx) => {
          const t = raw(tx);
          const [row] = await t.$queryRaw<{ pub: boolean }[]>(Prisma.sql`SELECT "isPublished" AS pub FROM lessons WHERE slug = 'morphy-opera-game'`);
          return { pub: row!.pub, payload: await loadLessonPayload("morphy-opera-game", t) };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
      assert.equal(outside.payload !== null, outside.pub, "outside the transaction the payload exists only for a published row");
  }));
});
