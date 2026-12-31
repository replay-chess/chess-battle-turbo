// Phase 8 SEO surfaces on a real Postgres with the seeded catalogue (phase-08 plan D8-5, D8-12, §3.1 sitemaps rows,
// §7.5; IC §4.1): the three catalogue sitemaps and the `/position/<ref>` resolver, called as the route handlers Next
// runs, against rows the product's own pipelines wrote (seed-content + B11 verification + B3 slugs + the 3,641 Lichess
// CC0 openings). Expectations are recomputed in SQL, never hard-coded, so rows other suites leave behind do not matter.
//
// - LEARN_PUBLIC_V3=on: slug URLs only (no cuid), exactly the visible legends / active A–E openings / verified, already
//   available positions; well-formed sitemap XML; a warm call runs no SQL statement (the cached volumes);
// - LEARN_PUBLIC_V3 off: today's two sitemaps (cuid URLs) and no positions sitemap (404);
// - the resolver: a position ref or slug → /legends/positions/<slug>, an opening ref (?type=opening) → /openings/<slug>,
//   a listed legend's ref → /legends/<slug>; 307 on test/dev, 308 in production; unknown, hidden, unverified or
//   malformed → 404.
//
// Skipped unless TEST_DATABASE_URL is set. Read-only.
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { getRedirectStatusCodeFromError, getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { NextRequest } from "next/server";
import { Prisma } from "@repo/db";
import { installTestDeps } from "../../test/helpers/route-harness";
import { countQueries } from "../../test/helpers/query-counter";
import { withCatalogLock } from "../../test/helpers/catalog-lock";
import { publicOrigin } from "../public-origin";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

// The public origin the sitemaps and robots.txt name (fix-r22: NEXT_PUBLIC_SITE_URL, else the production origin).
const BASE = publicOrigin();
const CUID = /^c[a-z0-9]{20,31}$/;

/** In-memory stand-in for Next's Data Cache (unstable_cache semantics: JSON round trip, keyed by keyParts). */
function memoryDataCache() {
  const store = new Map<string, string>();
  const cached = <T>(fn: () => Promise<T>, keyParts: string[]) => async (): Promise<T> => {
    const key = keyParts.join("|");
    if (!store.has(key)) store.set(key, JSON.stringify(await fn()));
    return JSON.parse(store.get(key)!) as T;
  };
  return Object.assign(cached, { clear: () => store.clear() });
}

function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return fn().finally(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

type Resolved = { status: number; location: string | null };

describe("P8 sitemaps and the /position resolver (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let restore: () => void = () => undefined;
  const dataCache = memoryDataCache();
  let prismaMod: typeof import("@/lib/prisma");
  let raw: typeof import("@/lib/games/snapshot.server").rawDb;
  let sitemaps: typeof import("@/lib/sitemaps");
  let legendsRoute: typeof import("@/app/sitemap-legends.xml/route");
  let openingsRoute: typeof import("@/app/sitemap-openings.xml/route");
  let positionsRoute: typeof import("@/app/sitemap-positions.xml/route");
  let resolver: typeof import("@/app/position/[referenceId]/route");

  before(async () => {
    restore = installTestDeps({ overrides: { dataCache: dataCache as never } }).restore;
    prismaMod = await import("@/lib/prisma");
    raw = (await import("@/lib/games/snapshot.server")).rawDb;
    sitemaps = await import("@/lib/sitemaps");
    legendsRoute = await import("@/app/sitemap-legends.xml/route");
    openingsRoute = await import("@/app/sitemap-openings.xml/route");
    positionsRoute = await import("@/app/sitemap-positions.xml/route");
    resolver = await import("@/app/position/[referenceId]/route");
  });
  after(() => restore());

  const rows = <T>(sql: Prisma.Sql) => raw(prismaMod.prisma).$queryRaw<T[]>(sql);
  const locsOf = async (res: Response) => {
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /^application\/xml/);
    return sitemaps.parseSitemapXml(await res.text());
  };
  const paths = (list: { loc: string }[]) => list.map((u) => u.loc.slice(BASE.length));
  /**
   * A whole-list comparison (sitemap vs SQL) on CI's shared database: under the P8 catalogue lock, with `tables` held
   * still for the test (SHARE mode: other sessions' writes wait, reads go on) and a cold Data Cache, so the route and
   * the SQL read one state. Without it, another file's B3 apply can slug a row between the two reads (a position
   * another phase's suite inserted showed up in the SQL but not in the sitemap). `tables` are listed in B3's own lock
   * order (legends, chess_positions, openings), so the two never wait on each other in a cycle.
   */
  const stillCatalog = (tables: string, fn: () => Promise<void>) =>
    withCatalogLock(prismaMod.prisma, () =>
      prismaMod.prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`LOCK TABLE ${tables} IN SHARE MODE`);
          dataCache.clear();
          await fn();
        },
        { maxWait: 120_000, timeout: 300_000 },
      ),
    );

  async function resolve(ref: string, query = "", appEnv = "test"): Promise<Resolved> {
    return withEnv({ NEXT_PUBLIC_APP_ENV: appEnv }, async () => {
      const req = new NextRequest(`http://localhost:3805/position/${ref}${query}`);
      try {
        const res = await resolver.GET(req, { params: Promise.resolve({ referenceId: ref }) });
        return { status: res.status, location: res.headers.get("location") };
      } catch (error) {
        assert.ok(isRedirectError(error), String(error));
        return { status: getRedirectStatusCodeFromError(error), location: getURLFromRedirectError(error) };
      }
    });
  }

  describe("LEARN_PUBLIC_V3=on", () => {
    const on = <T>(fn: () => Promise<T>) => withEnv({ LEARN_PUBLIC_V3: "on", LEGEND_MIN_POSITIONS: "1" }, fn);

    it("sitemap-legends: the visible legends (D8-15) by slug, nothing else", () => stillCatalog("legends, chess_positions, lessons", async () => {
        const list = await on(async () => locsOf(await legendsRoute.GET()));
        const expected = await rows<{ slug: string }>(Prisma.sql`
          SELECT l.slug FROM legends l
           WHERE l."isActive" AND l."isVisible" AND l.slug IS NOT NULL
             AND ((SELECT count(*) FROM chess_positions p WHERE p."isActive" AND p."verifiedAt" IS NOT NULL
                     AND (p."whitePlayerId" = l.id OR p."blackPlayerId" = l.id)) >= 1
                  OR EXISTS (SELECT 1 FROM lessons s WHERE s."legendId" = l.id AND s."isPublished"))`);
        assert.ok(expected.length >= 1, "the seed has visible legends");
        assert.deepEqual(new Set(paths(list)), new Set(expected.map((r) => `/legends/${r.slug}`)));
        assert.ok(paths(list).every((p) => !CUID.test(p.split("/").pop()!)), "slugs only");
        assert.ok(paths(list).includes("/legends/paul-morphy"));
    }));

    it("sitemap-openings: every active A–E opening by slug, narrated/mainline priorities, then the curated drills", () => stillCatalog("openings", async () => {
      const all = await on(async () => locsOf(await openingsRoute.GET()));
      // seo-r1: the curated (indexable) drill pages follow the openings: one per opening with an authored drill line.
      const drills = all.filter((u) => u.loc.startsWith(`${BASE}/learn/openings/drill/`));
      const expectedDrills = await rows<{ slug: string }>(Prisma.sql`
        SELECT slug FROM openings WHERE "isActive" AND slug IS NOT NULL AND eco >= 'A' AND eco < 'F' AND "drillLine" IS NOT NULL`);
      assert.deepEqual(new Set(drills.map((u) => u.loc.slice(`${BASE}/learn/openings/drill/`.length))), new Set(expectedDrills.map((r) => r.slug)));
      const list = all.filter((u) => !drills.includes(u));
      const expected = await rows<{ slug: string; mainline: boolean; narrated: boolean }>(Prisma.sql`
        SELECT slug, "isMainline" AS mainline, ("hasExplanation" OR explanation IS NOT NULL) AS narrated FROM openings
         WHERE "isActive" AND slug IS NOT NULL AND eco >= 'A' AND eco < 'F'`);
      assert.ok(expected.length >= 3_641, `the seeded catalogue (${expected.length})`);
      assert.equal(list.length, expected.length);
      const bySlug = new Map(expected.map((r) => [r.slug, r]));
      for (const u of list) {
        const slug = u.loc.slice(`${BASE}/openings/`.length);
        const row = bySlug.get(slug);
        assert.ok(row, slug);
        assert.ok(!CUID.test(slug), slug);
        assert.equal(u.priority, row.narrated ? 0.7 : row.mainline ? 0.6 : 0.5, slug);
      }
      assert.ok(paths(list).includes("/openings/italian-game"));
    }));

    it("sitemap-positions: the verified, available positions by slug (practice set 0.8)", () => stillCatalog("chess_positions", async () => {
        const list = await on(async () => locsOf(await positionsRoute.GET()));
        const expected = await rows<{ slug: string; practice: boolean }>(Prisma.sql`
          SELECT slug, ("practiceOrder" IS NOT NULL) AS practice FROM chess_positions
           WHERE "isActive" AND slug IS NOT NULL AND "verifiedAt" IS NOT NULL
             AND ("availableFrom" IS NULL OR "availableFrom" <= now())`);
        assert.deepEqual(new Set(paths(list)), new Set(expected.map((r) => `/legends/positions/${r.slug}`)));
        for (const slug of ["kasparov-topalov-1999", "byrne-fischer-1956", "anderssen-kieseritzky-1851", "topalov-shirov-1998", "opera-game"]) {
          const u = list.find((x) => x.loc === `${BASE}/legends/positions/${slug}`);
          assert.ok(u, `the verified practice position ${slug}`);
          assert.equal(u.priority, expected.find((r) => r.slug === slug)!.practice ? 0.8 : 0.6);
        }
        const inactive = await rows<{ slug: string }>(Prisma.sql`SELECT slug FROM chess_positions WHERE slug IS NOT NULL AND ("verifiedAt" IS NULL OR NOT "isActive")`);
        for (const r of inactive) assert.ok(!paths(list).includes(`/legends/positions/${r.slug}`), `${r.slug} is not public`);
    }));

    it("a warm sitemap request runs no SQL statement (the volumes are cached)", async () => {
      await on(async () => {
        await legendsRoute.GET();
        await openingsRoute.GET();
        await positionsRoute.GET();
        for (const route of [legendsRoute, openingsRoute, positionsRoute]) {
          const { statements } = await countQueries(async () => (await route.GET()).text());
          assert.equal(statements, 0);
        }
      });
    });

    it("robots.txt lists the positions sitemap", () => {
      assert.deepEqual(sitemaps.catalogueSitemaps(true).at(-1), `${BASE}/sitemap-positions.xml`);
    });
  });

  describe("LEARN_PUBLIC_V3 off (today's output)", () => {
    const off = <T>(fn: () => Promise<T>) => withEnv({ LEARN_PUBLIC_V3: undefined }, fn);

    it("sitemap-legends: the active, visible legends by cuid, with lastmod", async () => {
      const list = await off(async () => locsOf(await legendsRoute.GET()));
      const expected = await rows<{ ref: string }>(Prisma.sql`
        SELECT "referenceId" AS ref FROM legends WHERE "isActive" AND "isVisible" ORDER BY name`);
      assert.deepEqual(paths(list), expected.map((r) => `/legends/${r.ref}`));
      assert.ok(list.every((u) => u.lastmod && u.priority === 0.7));
    });

    it("sitemap-openings: every active opening by cuid", async () => {
      const list = await off(async () => locsOf(await openingsRoute.GET()));
      const n = await rows<{ n: bigint }>(Prisma.sql`SELECT count(*) AS n FROM openings WHERE "isActive"`);
      assert.equal(list.length, Number(n[0]!.n));
      assert.ok(paths(list).every((p) => CUID.test(p.slice("/openings/".length))), "cuid URLs, as before Phase 8");
    });

    it("no positions sitemap", async () => {
      const res = await off(() => positionsRoute.GET());
      assert.equal(res.status, 404);
    });
  });

  describe("/position/<ref> resolver (D8-12)", () => {
    it("a verified position's ref or slug → its detail page, 307 (308 in production)", async () => {
      const kt = (await rows<{ ref: string }>(Prisma.sql`SELECT "referenceId" AS ref FROM chess_positions WHERE slug = 'kasparov-topalov-1999'`))[0]!;
      assert.deepEqual(await resolve(kt.ref), { status: 307, location: "/legends/positions/kasparov-topalov-1999" });
      assert.deepEqual(await resolve("kasparov-topalov-1999"), { status: 307, location: "/legends/positions/kasparov-topalov-1999" });
      assert.deepEqual(await resolve(kt.ref, "", "dev"), { status: 307, location: "/legends/positions/kasparov-topalov-1999" });
      assert.deepEqual(await resolve(kt.ref, "", "production"), { status: 308, location: "/legends/positions/kasparov-topalov-1999" });
    });

    it("an opening's ref (with or without ?type=opening) → /openings/<slug>; a legend's ref → /legends/<slug>", async () => {
      const italian = (await rows<{ ref: string }>(Prisma.sql`SELECT "referenceId" AS ref FROM openings WHERE slug = 'italian-game'`))[0]!;
      assert.deepEqual(await resolve(italian.ref, "?type=opening"), { status: 307, location: "/openings/italian-game" });
      assert.deepEqual(await resolve(italian.ref), { status: 307, location: "/openings/italian-game" }, "a cuid names one row");
      assert.deepEqual(await resolve("italian-game", "?type=opening"), { status: 307, location: "/openings/italian-game" });
      const morphy = (await rows<{ ref: string }>(Prisma.sql`SELECT "referenceId" AS ref FROM legends WHERE slug = 'paul-morphy'`))[0]!;
      await withEnv({ LEGEND_MIN_POSITIONS: "1" }, async () => {
        assert.deepEqual(await resolve(morphy.ref), { status: 307, location: "/legends/paul-morphy" });
        assert.deepEqual(await resolve(morphy.ref, "", "production"), { status: 308, location: "/legends/paul-morphy" });
        assert.equal((await resolve("paul-morphy")).status, 404, "a legend slug is not a /position URL");
      });
    });

    it("unknown, not public or malformed → 404", async () => {
      const hidden = await rows<{ ref: string }>(Prisma.sql`
        SELECT "referenceId" AS ref FROM chess_positions WHERE slug IS NOT NULL AND ("verifiedAt" IS NULL OR NOT "isActive") LIMIT 3`);
      assert.ok(hidden.length > 0, "the seed has unverified positions (the two missing scores, the legacy rows)");
      for (const r of hidden) assert.equal((await resolve(r.ref)).status, 404, r.ref);
      const hiddenLegends = await rows<{ ref: string }>(Prisma.sql`SELECT "referenceId" AS ref FROM legends WHERE NOT "isActive" OR NOT "isVisible" LIMIT 3`);
      for (const r of hiddenLegends) assert.equal((await resolve(r.ref)).status, 404, `hidden legend ${r.ref}`);
      assert.equal((await resolve("czzzzzzzzzzzzzzzzzzzzzzzzz")).status, 404);
      assert.equal((await resolve("czzzzzzzzzzzzzzzzzzzzzzzzz", "?type=opening")).status, 404);
      for (const bad of ["KASPAROV", "a_b", "-x", "x".repeat(81)]) assert.equal((await resolve(bad)).status, 404, bad);
    });
  });
});
