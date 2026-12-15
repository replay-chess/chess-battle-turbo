// fix-r4 (staging 2026-12-15 finding 5): `GET /api/me/search?q=kasparov` took 5.3 s with Server-Timing dbn=18 and
// db=18489 (summed statement time) where the same search answered in 420 ms with dbn=4 a minute later. The search runs
// the member's games statement plus the catalogue loaders; on a Data Cache miss (a cold cache after a deploy, the
// daily expiry or a tag revalidation) every loader ran its volume statement, and concurrent misses of the same entry
// each ran it again: one palette search fanned out into ~15 statements (the legends volume, the positions volume
// twice, the opening slug index up to six times, the five opening letter volumes), all queued on one small pool.
//
// This suite runs the member search through Next's real Data Cache (test/helpers/next-data-cache.ts) and counts the
// statements (the same store route()'s Server-Timing `dbn` reads): cold, the count is small, bounded and the same for
// every query shape (a legend name, an opening name, a move list, a game opponent); warm, it is exactly the games
// statement.
//
// Skipped unless TEST_DATABASE_URL is set. Local Postgres only (the host is checked). Read only.
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { after, before, describe, it } from "node:test";
import { countQueries } from "../../test/helpers/query-counter";
import { installNextDataCache, type InstalledDataCache } from "../../test/helpers/next-data-cache";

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

/** Statements of one member search on a cold Data Cache: the catalogue volumes (one each) + the member's games. */
export const COLD_SEARCH_STATEMENTS_MAX = 4;

type Search = typeof import("./search");
type Catalog = typeof import("./p11-catalog-source.server");
type Prisma = typeof import("@/lib/prisma").prisma;

const QUERIES = ["kasparov", "sicilian", "e4 c5", "morphy", "zz-no-match"] as const;

describe("member search statement budget (Postgres, real Data Cache)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let search: Search;
  let catalog: Catalog;
  let db: Prisma;
  let cache: InstalledDataCache;
  let memberId: bigint;

  /** Every catalogue entry is purged (a cold cache, as after the daily expiry or a revalidation). */
  async function coldCache() {
    for (const tag of ["legends", "positions", "lessons", "openings", ...catalog.LETTERS.map((l) => `openings:${l}`)]) await cache.revalidateTag(tag);
    (catalog as { resetCatalogReadsForTests?: () => void }).resetCatalogReadsForTests?.();
  }

  before(async () => {
    cache = installNextDataCache();
    search = await import("./search");
    catalog = await import("./p11-catalog-source.server");
    db = (await import("@/lib/prisma")).prisma;
    const top = await db.gamePlayer.groupBy({ by: ["userId"], where: { endedAt: { not: null } }, _count: { _all: true }, orderBy: { _count: { userId: "desc" } }, take: 1 });
    assert.ok(top[0], "a member with finished games");
    memberId = top[0].userId;
  });
  after(async () => {
    cache?.uninstall();
    await db?.$disconnect();
  });

  for (const q of QUERIES) {
    it(`"${q}": a cold Data Cache costs at most ${COLD_SEARCH_STATEMENTS_MAX} statements, a warm one exactly the games statement`, async (t) => {
      await coldCache();
      const cold = await countQueries(() => search.searchCatalog({ q, limit: 10 }, { member: { id: memberId } }));
      assert.ok(
        cold.statements <= COLD_SEARCH_STATEMENTS_MAX,
        `cold search "${q}" ran ${cold.statements} statements (budget ${COLD_SEARCH_STATEMENTS_MAX}: legends, positions, openings, games)`,
      );
      const warm = await countQueries(() => search.searchCatalog({ q, limit: 10 }, { member: { id: memberId } }));
      t.diagnostic(`"${q}": cold ${cold.statements} statements, warm ${warm.statements}`);
      assert.equal(warm.statements, 1, `warm search "${q}": only the member's games statement`);
      assert.deepEqual(warm.result, cold.result, "the same results cold and warm");
    });
  }

  it("concurrent cold searches (palette keystrokes landing together) do not multiply the volume statements", async () => {
    await coldCache();
    const both = await countQueries(() =>
      Promise.all([
        search.searchCatalog({ q: "kasparov", limit: 10 }, { member: { id: memberId } }),
        search.searchCatalog({ q: "kasparo", limit: 10 }, { member: { id: memberId } }),
      ]),
    );
    assert.ok(both.statements <= COLD_SEARCH_STATEMENTS_MAX + 1, `two concurrent cold searches ran ${both.statements} statements`);
  });

  it("the public path (no member) on a cold cache reads only the volumes, and nothing when warm", async () => {
    await coldCache();
    const cold = await countQueries(() => search.searchCatalog({ q: "kasparov", limit: 4 }, { member: null }));
    assert.ok(cold.statements <= COLD_SEARCH_STATEMENTS_MAX - 1, `public cold search ran ${cold.statements} statements`);
    const warm = await countQueries(() => search.searchCatalog({ q: "kasparov", limit: 4 }, { member: null }));
    assert.equal(warm.statements, 0, "0 statements on a Data Cache hit (plan §12.2)");
  });
});
