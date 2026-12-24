/**
 * Phase-08 plan §12.2 rows CAT-1…6, ADM-5, ADM-6, INT-R and Legacy, through the real route() handlers on a real
 * Postgres: the seeded catalogue (3,641 Lichess CC0 openings, the legends and the five verified practice positions
 * written by WP-0's seeds and B3/B11, the Opera Game lesson built by J7). Time-dependent cases pin the server clock
 * with `x-rc-now` + `x-e2e-token` (X5). Next's Data Cache is replaced by an in-memory stand-in with the same
 * semantics (JSON round trip, key parts), so `dbq` and the cold/warm statement counts are real.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only: stage A runs it on `wp1_catalog`, WP-1's clone of
 * rc-p8-dev-pg (build/phase8/run/wp1/clone-db.sh), because some cases add rows (a hidden legend, an upcoming
 * position) that must never reach the shared stack's cache. Every row a case adds or changes is restored in `finally`.
 */
import "../../helpers/server-only-stub";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  AdminLegendsData,
  LegacyPickersData,
  LegendDetail,
  LegendsData,
  LessonsData,
  OpeningDetail,
  OpeningIndexData,
  OpeningsData,
  PositionDetail,
  PositionsData,
  RevalidateResult,
  VerifyPositionResult,
} from "@repo/contracts/http/catalog";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { Prisma } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, jsonOf, noParams, request, viewerFixture } from "../../helpers/route-harness";
import { WEB } from "../../helpers/route-modules";
import { withCatalogLock } from "../../helpers/catalog-lock";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const HOOKS = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", E2E_TEST_TOKEN: "tok-catalog-1234", ROUTE_VALIDATE_RESPONSES: "1" };
const INTERNAL_SECRET = "catalog-test-internal-secret";
const KT_SOURCE = readFileSync(path.join(WEB, "content/positions/sources/kasparov-topalov-1999.pgn"), "utf8");
const OPERA_SOURCE = readFileSync(path.join(WEB, "content/positions/sources/opera-game.pgn"), "utf8");

type Viewer = ReturnType<typeof viewerFixture>;

describe("P8 catalogue, admin and internal routes (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const store = new Map<string, string>();
  const dataCache = <T>(fn: () => Promise<T>, keyParts: string[]) => async (): Promise<T> => {
    const key = keyParts.join("|");
    if (!store.has(key)) store.set(key, JSON.stringify(await fn()));
    return JSON.parse(store.get(key)!) as T;
  };
  const revalidated: string[] = [];
  let restoreRevalidate: () => void = () => undefined;
  let routes: Record<string, RouteHandler>;
  let db: import("@/lib/games/snapshot.server").GamesDb;
  let prisma: typeof import("@/lib/prisma").prisma;

  before(async () => {
    process.env.INTERNAL_API_SECRET = INTERNAL_SECRET;
    const load = async (rel: string, method: "GET" | "POST") =>
      (await import(path.join(WEB, "app/api", rel, "route.ts")))[method] as RouteHandler;
    routes = {
      legends: await load("legends", "GET"),
      legendDetail: await load("catalog/legends/[slug]", "GET"),
      lessons: await load("catalog/lessons", "GET"),
      openings: await load("openings", "GET"),
      opening: await load("openings/[slug]", "GET"),
      openingIndex: await load("openings/index", "GET"),
      legacyPickers: await load("legacy/pickers", "GET"),
      positions: await load("positions", "GET"),
      position: await load("positions/[slug]", "GET"),
      verify: await load("admin/positions/[slug]/verify", "POST"),
      adminLegends: await load("admin/legends", "GET"),
      revalidate: await load("internal/revalidate", "POST"),
    };
    prisma = (await import("@/lib/prisma")).prisma;
    db = (await import("@/lib/games/snapshot.server")).rawDb(prisma);
    const { setRevalidateDeps } = await import("@/lib/catalog/revalidate");
    restoreRevalidate = setRevalidateDeps({ revalidate: (tag) => void revalidated.push(tag), report: () => undefined });
  });
  after(() => restoreRevalidate());
  beforeEach(() => {
    store.clear();
    revalidated.length = 0;
  });

  async function call(
    handler: RouteHandler,
    pathAndQuery: string,
    opts: { params?: Record<string, string>; viewer?: Viewer | null; headers?: Record<string, string>; body?: unknown; now?: string } = {},
  ) {
    const t = installTestDeps({
      env: { ...HOOKS, INTERNAL_API_SECRET: INTERNAL_SECRET },
      userId: opts.viewer ? "user_catalog" : null,
      viewer: opts.viewer ?? null,
      overrides: { dataCache: dataCache as never },
    });
    try {
      const headers: Record<string, string> = { ...opts.headers };
      if (opts.now) Object.assign(headers, { "x-rc-now": String(Date.parse(opts.now)), "x-e2e-token": HOOKS.E2E_TEST_TOKEN });
      const req = request(pathAndQuery, {
        method: opts.body === undefined ? "GET" : "POST",
        headers: opts.body === undefined ? headers : { "content-type": "application/json", ...headers },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
      const res = await handler(req, noParams(opts.params ?? {}));
      for (const task of t.recorded.afterTasks) await task();
      const line = [...t.recorded.logs].reverse().find((l) => l.message === "api");
      return { res, statements: Number(line?.context.dbStatements ?? NaN), recorded: t.recorded };
    } finally {
      t.restore();
    }
  }

  const version = async () => {
    const { getCatalogVersion } = await import("@/lib/data/catalog/volumes");
    const t = installTestDeps({ overrides: { dataCache: dataCache as never } });
    try {
      return await getCatalogVersion();
    } finally {
      t.restore();
    }
  };

  const errorOf = async (res: Response) => ErrorEnvelope.parse(await jsonOf(res)).error;

  /** The CDN-safety headers every catalogue success carries (§11 CDN safety). */
  function assertCdnSafe(res: Response) {
    assert.equal(res.headers.get("set-cookie"), null);
    assert.ok(!/cookie/i.test(res.headers.get("vary") ?? ""), `vary ${res.headers.get("vary")}`);
    assert.equal(res.headers.get("x-request-id"), null);
  }

  // ── CAT-1 ──────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("CAT-1 GET /api/legends", () => {
    it("contract parse; visible legends only; public-static tags; immutable only with the current v; dbq", async () => {
      const cold = await call(routes.legends!, "/api/legends");
      assert.equal(cold.res.status, 200, await cold.res.clone().text());
      const cards = ok(LegendsData).parse(await cold.res.json()).data;
      assert.ok(cards.length >= 6, `the seeded legends with verified positions (${cards.length})`);
      // D8-15: a legend is listed by its verified positions on EITHER side (or a lesson), so an opponent-only legend
      // (Topalov in Kasparov–Topalov) is listed; the card's count is what its page lets the member play (300f47d1,
      // staging 8-9-11 m5), so such a card says 0 and offers no Play.
      for (const c of cards) {
        assert.equal(c.positionsCount === 0, c.playSlug === null, `${c.slug}: a play slug exactly when a position is playable`);
      }
      const eitherSide = await db.$queryRaw<{ slug: string; n: number }[]>(Prisma.sql`
        SELECT l.slug, (SELECT count(*) FROM chess_positions p WHERE p."isActive" AND p."verifiedAt" IS NOT NULL
                          AND (p."whitePlayerId" = l.id OR p."blackPlayerId" = l.id))::int AS n
          FROM legends l WHERE l.slug = ANY(${cards.map((c) => c.slug)}::text[])`);
      const visibleBy = new Map(eitherSide.map((r) => [r.slug, r.n]));
      assert.ok(cards.every((c) => (visibleBy.get(c.slug) ?? 0) >= 1 || c.lessonsCount >= 1), "every listed legend passes D8-15");
      assert.equal(cold.res.headers.get("cache-control"), "public, max-age=0, must-revalidate");
      assert.equal(cold.res.headers.get("vercel-cdn-cache-control"), "public, s-maxage=3600, stale-while-revalidate=86400");
      assert.equal(cold.res.headers.get("vercel-cache-tag"), "legends");
      assertCdnSafe(cold.res);
      assert.ok(cold.statements > 0);
      assert.equal(cold.res.headers.get("server-timing"), `dbq;desc="${cold.statements}"`);
      const warm = await call(routes.legends!, "/api/legends");
      assert.equal(warm.statements, 0);
      assert.equal(warm.res.headers.get("server-timing"), 'dbq;desc="0"');
      const v = await version();
      const current = await call(routes.legends!, `/api/legends?v=${v}`);
      assert.equal(current.res.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assert.equal(current.res.headers.get("vercel-cache-tag"), "legends");
      assertCdnSafe(current.res);
      const stale = await call(routes.legends!, "/api/legends?v=00000000");
      assert.equal(stale.res.headers.get("cache-control"), "public, max-age=0, must-revalidate");
    });

    it("a hidden legend is excluded even with a verified position; visible once isVisible (rolled back)", () => withCatalogLock(prisma, async () => {
        const slug = `p8-test-hidden-${Date.now()}`;
        const legend = (
          await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
            INSERT INTO legends ("referenceId", name, era, "shortDescription", "isActive", "isVisible", slug, "eraKey", "updatedAt")
            VALUES (${`cp8hidden${Date.now()}aaaaaaaaaaa`.slice(0, 25)}, ${`P8 Hidden ${Date.now()}`}, 'Modern Era', 'test row', true, false, ${slug}, 'modern', now())
            RETURNING id`)
        )[0]!;
        const fen = `rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 ${100 + (Date.now() % 800)}`;
        try {
          await db.$executeRaw(Prisma.sql`
            INSERT INTO chess_positions ("referenceId", fen, "sideToMove", "isActive", "whitePlayerId", slug, "verifiedAt", "heroSide", "updatedAt")
            VALUES (${`cp8hiddenpos${Date.now()}aaaa`.slice(0, 25)}, ${fen}, 'w', true, ${legend.id}, ${`${slug}-pos`}, now(), 'w', now())`);
          const hidden = ok(LegendsData).parse(await (await call(routes.legends!, "/api/legends")).res.json()).data;
          assert.ok(!hidden.some((c) => c.slug === slug), "hidden legend listed");
          await db.$executeRaw(Prisma.sql`UPDATE legends SET "isVisible" = true WHERE id = ${legend.id}`);
          store.clear();
          const shown = ok(LegendsData).parse(await (await call(routes.legends!, "/api/legends")).res.json()).data;
          assert.equal(shown.find((c) => c.slug === slug)?.playSlug, `${slug}-pos`);
        } finally {
          await db.$executeRaw(Prisma.sql`DELETE FROM chess_positions WHERE "whitePlayerId" = ${legend.id}`);
          await db.$executeRaw(Prisma.sql`DELETE FROM legends WHERE id = ${legend.id}`);
        }
    }));

    it("an unknown query parameter is rejected (strict)", async () => {
      const { res } = await call(routes.legends!, "/api/legends?isVisible=true");
      assert.equal(res.status, 400);
      assert.equal((await errorOf(res)).code, "validation_failed");
      assert.equal(res.headers.get("cache-control"), "private, no-store");
    });
  });

  // ── The native apps' legend page and lesson list (N1, N2) ───────────────────────────────────────────────────────
  describe("GET /api/catalog/legends/{slug} and /api/catalog/lessons", () => {
    it("N1: a legend with its lessons and playable positions; CDN tags; immutable only with the current v; 0 statements warm", async () => {
      const path = "/api/catalog/legends/paul-morphy";
      const cold = await call(routes.legendDetail!, path, { params: { slug: "paul-morphy" } });
      assert.equal(cold.res.status, 200, await cold.res.clone().text());
      const text = await cold.res.clone().text();
      for (const key of ["legendMoveUci", "legendMoveSan", "legendMateMove", '"pgn"']) assert.ok(!text.includes(key), key);
      const d = ok(LegendDetail).parse(await cold.res.json()).data;
      assert.equal(d.short, "Morphy");
      const cards = ok(LegendsData).parse(await (await call(routes.legends!, "/api/legends")).res.json()).data;
      assert.deepEqual(d.card, cards.find((c) => c.slug === "paul-morphy"), "the same card as CAT-1");
      assert.equal(d.positions.length, d.card.positionsCount);
      assert.ok(d.positions.every((p) => /^vs .+, move \d+$/.test(p.title)), d.positions.map((p) => p.title).join("; "));
      assert.ok(d.positions.every((p) => p.position.title.length > 0), "N5: every card has a title");
      const opera = d.lessons.find((l) => l.slug === "morphy-opera-game");
      assert.equal(opera?.title, "The Opera Game");
      assert.equal(opera?.orient, "w");
      assert.equal(cold.res.headers.get("vercel-cache-tag"), "legends,lessons,positions,legend:paul-morphy");
      assert.equal(cold.res.headers.get("cache-control"), "public, max-age=0, must-revalidate");
      assertCdnSafe(cold.res);
      const current = await call(routes.legendDetail!, `${path}?v=${await version()}`, { params: { slug: "paul-morphy" } });
      assert.equal(current.statements, 0);
      assert.equal(current.res.headers.get("cache-control"), "public, max-age=31536000, immutable");
    });

    it("N1: an unknown legend → 404, a bad slug or an unknown query key → 400; errors are never cached", async () => {
      const missing = await call(routes.legendDetail!, "/api/catalog/legends/no-such-legend", { params: { slug: "no-such-legend" } });
      assert.equal(missing.res.status, 404);
      assert.equal(missing.res.headers.get("cache-control"), "private, no-store");
      assert.equal((await call(routes.legendDetail!, "/api/catalog/legends/Not_A_Slug", { params: { slug: "Not_A_Slug" } })).res.status, 400);
      assert.equal((await call(routes.legendDetail!, "/api/catalog/legends/paul-morphy?x=1", { params: { slug: "paul-morphy" } })).res.status, 400);
    });

    it("N2: every published lesson with the path first; tags; no lesson content", async () => {
      const { res } = await call(routes.lessons!, "/api/catalog/lessons");
      assert.equal(res.status, 200, await res.clone().text());
      const text = await res.clone().text();
      const data = ok(LessonsData).parse(await res.json()).data;
      const published = await db.$queryRaw<{ slug: string }[]>(Prisma.sql`SELECT slug FROM lessons WHERE "isPublished"`);
      assert.deepEqual(data.lessons.map((l) => l.slug).sort(), published.map((l) => l.slug).sort());
      assert.ok(data.path.length <= 5 && data.path.every((p) => data.lessons.some((l) => l.slug === p.slug)));
      const opera = data.lessons.find((l) => l.slug === "morphy-opera-game");
      assert.deepEqual([opera?.title, opera?.legendShort, opera?.year, opera?.initials], ["The Opera Game", "Morphy", 1858, "PM"]);
      for (const key of ["steps", "checkpoint", "alsoAccept"]) assert.ok(!text.includes(key), `${key}: a lesson's content is for members`);
      assert.equal(res.headers.get("vercel-cache-tag"), "lessons,legends");
      assertCdnSafe(res);
    });
  });

  // ── CAT-3 ──────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("CAT-3 GET /api/openings", () => {
    it("browse: page 1 = 48 + cursor + total; page 2 has no duplicate; tags; immutable with v", async () => {
      const v = await version();
      const p1 = await call(routes.openings!, `/api/openings?v=${v}`);
      assert.equal(p1.res.status, 200, await p1.res.clone().text());
      const body1 = ok(OpeningsData).parse(await p1.res.json()) as { data: { slug: string }[]; meta: { nextCursor: string; total: number } };
      assert.equal(body1.data.length, 48);
      assert.ok(body1.meta.nextCursor);
      const mainline = Number(
        // ECO families A–E only: other suites on a shared database insert non-ECO rows (packages/db seeds.int: 'Z99').
        (await db.$queryRaw<{ n: bigint }[]>(
          Prisma.sql`SELECT count(*) AS n FROM openings WHERE "isActive" AND slug IS NOT NULL AND "isMainline" AND eco >= 'A' AND eco < 'F'`,
        ))[0]!.n,
      );
      assert.equal(body1.meta.total, mainline);
      assert.equal(p1.res.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assert.equal(p1.res.headers.get("vercel-cache-tag"), "openings");
      assertCdnSafe(p1.res);
      const p2 = await call(routes.openings!, `/api/openings?v=${v}&cursor=${body1.meta.nextCursor}`);
      const body2 = (await p2.res.json()) as { data: { slug: string }[]; meta: { nextCursor: string; total?: number } };
      assert.equal(body2.data.length, 48);
      assert.equal(body2.meta.total, undefined, "total only on page 1");
      const seen = new Set(body1.data.map((o) => o.slug));
      assert.ok(body2.data.every((o) => !seen.has(o.slug)));
    });

    it("exact ECO first ('c50'), move prefix, name; family filter", async () => {
      const get = async (q: string) =>
        ((await (await call(routes.openings!, `/api/openings?${q}`)).res.json()) as { data: { slug: string; eco: string; name: string }[] }).data;
      const eco = await get("q=c50");
      assert.ok(eco.length > 0);
      assert.ok(eco.every((o) => o.eco === "C50"), "every exact-ECO hit outranks the rest");
      // Every hit continues the line (popularity is 0 until J8 runs, so equal scores sort by slug).
      const moves = await get(`q=${encodeURIComponent("1. e4 e5 2. Nf3 Nc6 3. Bc4")}`);
      assert.ok(moves.some((o) => o.slug === "italian-game"));
      const italianFamily = (await db.$queryRaw<{ slug: string }[]>(Prisma.sql`
        SELECT slug FROM openings WHERE "isActive" AND slug IS NOT NULL AND pgn LIKE '1. e4 e5 2. Nf3 Nc6 3. Bc4%'`)).map((r) => r.slug);
      assert.ok(moves.every((o) => italianFamily.includes(o.slug)), "a move-prefix hit is a continuation of the line");
      assert.equal(moves.length, Math.min(48, italianFamily.length));
      const name = await get("q=sicilian");
      assert.ok(name[0]!.name.startsWith("Sicilian Defense"));
      const family = await get("family=b");
      assert.equal(family.length, 48);
      assert.ok(family.every((o) => o.eco.startsWith("B")));
      const tagged = await call(routes.openings!, "/api/openings?family=e");
      assert.equal(tagged.res.headers.get("vercel-cache-tag"), "openings,openings:e");
    });

    it("a 1-character q → 400; % and _ are literal (no SQL wildcards); a stale cursor → 400 cursor_stale", async () => {
      const short = await call(routes.openings!, "/api/openings?q=a");
      assert.equal(short.res.status, 400);
      const percent = (await (await call(routes.openings!, "/api/openings?q=%25%25")).res.json()) as { data: unknown[] };
      assert.deepEqual(percent.data, []);
      const underscore = (await (await call(routes.openings!, "/api/openings?q=__")).res.json()) as { data: unknown[] };
      assert.deepEqual(underscore.data, []);
      const { encodeCursor } = await import("@/lib/catalog/openings");
      const stale = await call(routes.openings!, `/api/openings?cursor=${encodeCursor(48, "00000000")}`);
      assert.equal(stale.res.status, 400);
      assert.equal((await errorOf(stale.res)).fields?.cursor, "cursor_stale");
    });
  });

  // ── CAT-2, CAT-6 ───────────────────────────────────────────────────────────────────────────────────────────────
  describe("CAT-2 / CAT-6", () => {
    it("CAT-2: the Italian Game with its line; unknown slug → 404; per-opening tags", async () => {
      const { res } = await call(routes.opening!, "/api/openings/italian-game", { params: { slug: "italian-game" } });
      assert.equal(res.status, 200, await res.clone().text());
      const detail = ok(OpeningDetail).parse(await res.json()).data;
      assert.equal(detail.eco, "C50");
      assert.equal(detail.userColor, "w");
      assert.deepEqual(detail.plies.uci.slice(0, 5), ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"]);
      assert.equal(res.headers.get("vercel-cache-tag"), "openings,opening:italian-game,openings:c,positions");
      // Native N6: the opening's ref starts a game from it; the line, the legends who played it, the explanation.
      const ref = (await db.$queryRaw<{ ref: string }[]>(Prisma.sql`SELECT "referenceId" AS ref FROM openings WHERE slug = 'italian-game'`))[0]!.ref;
      assert.equal(detail.ref, ref);
      assert.equal(detail.line, "1.e4 e5 2.Nf3 Nc6 3.Bc4");
      assert.ok(Array.isArray(detail.prose));
      const played = (await db.$queryRaw<{ eco: string; slug: string }[]>(Prisma.sql`
        SELECT o.slug, p."ecoCode" AS eco FROM chess_positions p JOIN openings o ON o.eco = p."ecoCode" AND o."isActive" AND o.slug IS NOT NULL
         WHERE p.slug = 'kasparov-topalov-1999' LIMIT 1`))[0]!;
      const kt = ok(OpeningDetail).parse(await (await call(routes.opening!, `/api/openings/${played.slug}`, { params: { slug: played.slug } })).res.json()).data;
      assert.deepEqual(kt.legends.find((l) => l.slug === "garry-kasparov"), { slug: "garry-kasparov", label: "Kasparov vs Topalov, 1999", initials: "GK" });
      for (const key of ["legendMoveUci", "legendMoveSan", "legendMateMove", "d1d4"]) assert.ok(!JSON.stringify(kt).includes(key), key);
      const missing = await call(routes.opening!, "/api/openings/no-such-opening", { params: { slug: "no-such-opening" } });
      assert.equal(missing.res.status, 404);
      const badSlug = await call(routes.opening!, "/api/openings/Not_A_Slug", { params: { slug: "Not_A_Slug" } });
      assert.equal(badSlug.res.status, 400);
    });

    it("CAT-6: mainline tuples of one family; refs that resolve", async () => {
      const { res } = await call(routes.openingIndex!, "/api/openings/index?family=c", {});
      assert.equal(res.status, 200, await res.clone().text());
      const rows = ok(OpeningIndexData).parse(await res.json()).data.rows;
      assert.ok(rows.length > 900);
      assert.ok(rows.every(([, eco]) => eco.startsWith("C")));
      const notMainline = Number(
        (await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM openings WHERE "isActive" AND "isMainline" AND eco LIKE 'C%' AND slug IS NOT NULL`))[0]!.n,
      );
      assert.equal(rows.length, notMainline);
      const italian = rows.find(([slug]) => slug === "italian-game")!;
      const ref = (await db.$queryRaw<{ ref: string }[]>(Prisma.sql`SELECT "referenceId" AS ref FROM openings WHERE slug = 'italian-game'`))[0]!.ref;
      assert.deepEqual(italian, ["italian-game", "C50", "Italian Game", ref]);
      assert.equal(res.headers.get("vercel-cache-tag"), "openings,openings:c");
      assert.equal((await call(routes.openingIndex!, "/api/openings/index")).res.status, 400, "family is required");
    });
  });

  // ── The legacy /play pickers (FIX-1) ──────────────────────────────────────────────────────────────────────────
  describe("legacy pickers", () => {
    it("every active visible legend (whatever its positions, slug or portrait) and every active opening, variants included", async () => {
      const { res } = await call(routes.legacyPickers!, "/api/legacy/pickers", {});
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(res.headers.get("vercel-cache-tag"), "legends,openings");
      assertCdnSafe(res);
      const data = ok(LegacyPickersData).parse(await res.json()).data;
      const legends = await db.$queryRaw<{ ref: string; photo: string | null; desc: string }[]>(Prisma.sql`
        SELECT "referenceId" AS ref, "profilePhotoUrl" AS photo, "shortDescription" AS desc FROM legends
         WHERE "isActive" AND "isVisible" ORDER BY name`);
      assert.deepEqual(data.legends.map((l) => l.id), legends.map((l) => l.ref), "the pre-P8 legend set, by name");
      assert.deepEqual(data.legends.map((l) => [l.profilePhotoUrl, l.description]), legends.map((l) => [l.photo, l.desc]), "photo and description as stored");
      // More legends than CAT-1 shows: D8-15 (verified positions) does not apply to the legacy picker.
      const cat1 = ok(LegendsData).parse(await (await call(routes.legends!, "/api/legends")).res.json()).data;
      assert.ok(data.legends.length >= cat1.length);
      const { active, variants } = (await db.$queryRaw<{ active: number; variants: number }[]>(Prisma.sql`
        SELECT count(*)::int AS active, count(*) FILTER (WHERE NOT "isMainline")::int AS variants FROM openings WHERE "isActive"`))[0]!;
      assert.equal(data.openings.length, active, "every active opening");
      assert.ok(variants > 0, "the from-zero catalogue has ECO variants");
      const variantRefs = await db.$queryRaw<{ ref: string }[]>(Prisma.sql`SELECT "referenceId" AS ref FROM openings WHERE "isActive" AND NOT "isMainline" LIMIT 3`);
      const listed = new Set(data.openings.map((o) => o.id));
      for (const v of variantRefs) assert.ok(listed.has(v.ref), `variant ${v.ref} listed`);
      // A hidden legend is not listed; an inactive opening is not either (rolled back).
      await withCatalogLock(prisma, async () => {
        const hidden = legends[0];
        if (!hidden) return;
        await db.$executeRaw(Prisma.sql`UPDATE legends SET "isVisible" = false WHERE "referenceId" = ${hidden.ref}`);
        try {
          store.clear();
          const again = ok(LegacyPickersData).parse(await (await call(routes.legacyPickers!, "/api/legacy/pickers", {})).res.json()).data;
          assert.ok(!again.legends.some((l) => l.id === hidden.ref), "a hidden legend is not listed");
        } finally {
          await db.$executeRaw(Prisma.sql`UPDATE legends SET "isVisible" = true WHERE "referenceId" = ${hidden.ref}`);
          store.clear();
        }
      });
    });
  });

  // ── CAT-4, CAT-5 ───────────────────────────────────────────────────────────────────────────────────────────────
  describe("CAT-4 / CAT-5", () => {
    it("CAT-4: no spoiler keys; unverified and inactive → 404", async () => {
      const { res } = await call(routes.position!, "/api/positions/kasparov-topalov-1999", { params: { slug: "kasparov-topalov-1999" } });
      assert.equal(res.status, 200, await res.clone().text());
      const text = await res.clone().text();
      // (The SAN "Rxd4" is in the prefix — 15.Rxd4 was played before the position — so the check is on the keys and on
      // the move's own UCI.)
      for (const key of ["legendMoveUci", "legendMoveSan", "legendMateMove", '"pgn"', '"d1d4"']) assert.ok(!text.includes(key), key);
      const detail = ok(PositionDetail).parse(await res.json()).data;
      assert.equal(detail.heroSide, "w");
      assert.ok(Array.isArray(detail.articles), "native N8: the articles about the position");
      assert.equal(detail.startPly, 46);
      assert.equal(detail.prefixSans.split(" ").length, 46);
      assert.equal(detail.legendRefs.white?.slug, "garry-kasparov");
      assert.equal(detail.legendRefs.white?.living, true);
      assert.equal(res.headers.get("vercel-cache-tag"), "positions,position:kasparov-topalov-1999");
      const unverified = (await db.$queryRaw<{ slug: string }[]>(
        Prisma.sql`SELECT slug FROM chess_positions WHERE "isActive" AND "verifiedAt" IS NULL AND slug IS NOT NULL LIMIT 1`,
      ))[0]!.slug;
      assert.equal((await call(routes.position!, `/api/positions/${unverified}`, { params: { slug: unverified } })).res.status, 404);
      const inactive = "morphy-anderssen-1858-game-9";
      assert.equal((await call(routes.position!, `/api/positions/${inactive}`, { params: { slug: inactive } })).res.status, 404);
    });

    it("CAT-5 legend-practice: KT, BF, AK, TS, Opera; theme counts; legend:<unknown> → 404; no spoilers", () => withCatalogLock(prisma, async () => {
        const { res } = await call(routes.positions!, "/api/positions?collection=legend-practice");
        assert.equal(res.status, 200, await res.clone().text());
        const text = await res.clone().text();
        for (const key of ["legendMove", "legendMateMove", '"pgn"']) assert.ok(!text.includes(key), key);
        const json = (await res.json()) as { meta: { nextCursor: null; themes: { key: string; count: number }[] } };
        const body = { data: ok(PositionsData).parse(json).data, meta: json.meta };
        assert.deepEqual(body.data.map((p) => p.slug), [
          "kasparov-topalov-1999",
          "byrne-fischer-1956",
          "anderssen-kieseritzky-1851",
          "topalov-shirov-1998",
          "opera-game",
        ]);
        assert.deepEqual(body.meta.themes, [
          { key: "attack", count: 2 },
          { key: "sacrifice", count: 2 },
          { key: "endgame", count: 1 },
        ]);
        const sacrifice = (await (await call(routes.positions!, "/api/positions?collection=legend-practice&theme=sacrifice")).res.json()) as {
          data: { slug: string }[];
        };
        assert.deepEqual(sacrifice.data.map((p) => p.slug), ["kasparov-topalov-1999", "byrne-fischer-1956"]);
        const morphy = (await (await call(routes.positions!, "/api/positions?collection=legend:paul-morphy")).res.json()) as { data: { slug: string }[] };
        // Morphy's own set: the Opera Game (practice order 5) first, then any other verified Morphy-hero position, the
        // order recomputed in SQL (practiceOrder NULLS LAST, eventDate NULLS LAST, id). Other suites sharing this database
        // (CI's integration job) may leave a verified Morphy position of their own; the catalogue must list it too.
        const morphyRows = await db.$queryRaw<{ slug: string }[]>(Prisma.sql`
          SELECT cp.slug FROM chess_positions cp
            JOIN legends l ON l.id = CASE cp."heroSide" WHEN 'w' THEN cp."whitePlayerId" WHEN 'b' THEN cp."blackPlayerId"
                                          ELSE COALESCE(cp."whitePlayerId", cp."blackPlayerId") END
           WHERE l.slug = 'paul-morphy' AND cp."isActive" AND cp."verifiedAt" IS NOT NULL AND cp.slug IS NOT NULL
             AND (cp."availableFrom" IS NULL OR cp."availableFrom" <= now())
           ORDER BY cp."practiceOrder" ASC NULLS LAST, cp."eventDate" ASC NULLS LAST, cp.id`);
        assert.equal(morphy.data[0]?.slug, "opera-game");
        assert.deepEqual(morphy.data.map((p) => p.slug), morphyRows.map((r) => r.slug));
        const unknown = await call(routes.positions!, "/api/positions?collection=legend:nobody-at-all");
        assert.equal(unknown.res.status, 404);
        const paged = (await (await call(routes.positions!, "/api/positions?collection=legend-practice&limit=2")).res.json()) as {
          data: unknown[];
          meta: { nextCursor: string };
        };
        assert.equal(paged.data.length, 2);
        const next = (await (await call(routes.positions!, `/api/positions?collection=legend-practice&limit=2&cursor=${paged.meta.nextCursor}`)).res.json()) as {
          data: { slug: string }[];
        };
        assert.deepEqual(next.data.map((p) => p.slug), ["anderssen-kieseritzky-1851", "topalov-shirov-1998"]);
    }));

    it("CAT-5 meta.hint for a future availableFrom at x-rc-now (public-short), included once it passed; q → public-short", () => withCatalogLock(prisma, async () => {
        try {
          await db.$executeRaw(Prisma.sql`UPDATE chess_positions SET "availableFrom" = '2026-12-05T00:00:00Z' WHERE slug = 'opera-game'`);
          const before = await call(routes.positions!, "/api/positions?collection=legend-practice", { now: "2026-11-18T12:00:00.000Z" });
          const b = (await before.res.json()) as { data: { slug: string }[]; meta: { hint?: string } };
          assert.ok(!b.data.some((p) => p.slug === "opera-game"));
          assert.equal(b.meta.hint, "Morphy positions arrive in December");
          assert.equal(before.res.headers.get("cache-control"), "public, max-age=0");
          assert.equal(before.res.headers.get("vercel-cdn-cache-control"), "public, s-maxage=15, stale-while-revalidate=60");
          const later = await call(routes.positions!, "/api/positions?collection=legend-practice", { now: "2026-12-06T12:00:00.000Z" });
          const l = (await later.res.json()) as { data: { slug: string }[]; meta: { hint?: string } };
          assert.ok(l.data.some((p) => p.slug === "opera-game"));
          assert.equal(l.meta.hint, undefined);
        } finally {
          await db.$executeRaw(Prisma.sql`UPDATE chess_positions SET "availableFrom" = NULL WHERE slug = 'opera-game'`);
        }
        const v = await version();
        const q = await call(routes.positions!, `/api/positions?collection=legend-practice&q=kasparov&v=${v}`);
        assert.equal(q.res.headers.get("cache-control"), "public, max-age=0");
        assert.deepEqual(((await q.res.json()) as { data: { slug: string }[] }).data.map((p) => p.slug), ["kasparov-topalov-1999"]);
    }));
  });

  // ── ADM-5, ADM-6 ───────────────────────────────────────────────────────────────────────────────────────────────
  describe("ADM-5 / ADM-6", () => {
    const admin = viewerFixture({ role: "admin" });
    const member = viewerFixture();

    it("non-admin → 403; signed out → 401", async () => {
      for (const [handler, p, body] of [
        [routes.verify!, "/api/admin/positions/opera-game/verify", {}],
        [routes.adminLegends!, "/api/admin/legends", undefined],
      ] as const) {
        assert.equal((await call(handler, p, { params: { slug: "opera-game" }, body })).res.status, 401);
        assert.equal((await call(handler, p, { params: { slug: "opera-game" }, body, viewer: member })).res.status, 403);
      }
    });

    it("ADM-5: a passing source PGN with apply writes verifiedAt, prefixSans and an audit row, then revalidates", () => withCatalogLock(prisma, async () => {
        const adminUser = (await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users ORDER BY id LIMIT 1`))[0]!;
        const before = (await db.$queryRaw<{ verifiedAt: Date; verifiedById: bigint | null; prefixSans: string }[]>(
          Prisma.sql`SELECT "verifiedAt", "verifiedById", "prefixSans" FROM chess_positions WHERE slug = 'kasparov-topalov-1999'`,
        ))[0]!;
        const now = "2026-11-18T09:30:00.000Z";
        const auditCount = async () =>
          Number((await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`
            SELECT count(*) AS n FROM audit_logs
             WHERE action = 'position.verify' AND category = 'ADMIN' AND "targetId" = 'kasparov-topalov-1999' AND at = ${new Date(now)}`))[0]!.n);
        const auditsBefore = await auditCount();
        try {
          const { res } = await call(routes.verify!, "/api/admin/positions/kasparov-topalov-1999/verify", {
            params: { slug: "kasparov-topalov-1999" },
            viewer: { ...admin, id: adminUser.id },
            body: { sourcePgn: KT_SOURCE, apply: true },
            now,
          });
          assert.equal(res.status, 200, await res.clone().text());
          const out = ok(VerifyPositionResult).parse(await res.json()).data;
          assert.deepEqual(out.issues, []);
          assert.equal(out.ok, true);
          assert.equal(out.applied, true);
          assert.equal(out.computed.legendMoveUci, "d1d4");
          assert.equal(out.computed.startPly, 46);
          assert.equal(res.headers.get("cache-control"), "private, no-store");
          const row = (await db.$queryRaw<{ verifiedAt: Date; verifiedById: bigint; prefixSans: string }[]>(
            Prisma.sql`SELECT "verifiedAt", "verifiedById", "prefixSans" FROM chess_positions WHERE slug = 'kasparov-topalov-1999'`,
          ))[0]!;
          assert.equal(row.verifiedAt.toISOString(), now);
          assert.equal(row.verifiedById, adminUser.id);
          assert.equal(row.prefixSans.split(" ").length, 46);
          assert.equal(await auditCount(), auditsBefore + 1, "one audit_logs row (ADMIN, position.verify)");
          assert.ok(revalidated.includes("position:kasparov-topalov-1999"));
          assert.ok(revalidated.includes("legend:garry-kasparov"));
          assert.ok(revalidated.includes("catalog-version"));
        } finally {
          await db.$executeRaw(Prisma.sql`UPDATE chess_positions SET "verifiedAt" = ${before.verifiedAt}, "verifiedById" = ${before.verifiedById}
            WHERE slug = 'kasparov-topalov-1999'`);
        }
    }));

    it("ADM-5: a failing PGN lists its issues and writes nothing", async () => {
      const before = (await db.$queryRaw<{ verifiedAt: Date }[]>(Prisma.sql`SELECT "verifiedAt" FROM chess_positions WHERE slug = 'kasparov-topalov-1999'`))[0]!;
      const { res, recorded } = await call(routes.verify!, "/api/admin/positions/kasparov-topalov-1999/verify", {
        params: { slug: "kasparov-topalov-1999" },
        viewer: admin,
        body: { sourcePgn: OPERA_SOURCE, apply: true },
      });
      assert.equal(res.status, 200, await res.clone().text());
      const out = ok(VerifyPositionResult).parse(await res.json()).data;
      assert.equal(out.ok, false);
      // plan §10.2: `catalog.verify_failed {slug, issues}` (a warning; no PGN, no FEN).
      const msg = recorded.messages.find((m) => m.message === "catalog.verify_failed");
      assert.ok(msg, "catalog.verify_failed captured");
      const ctx = msg.context as { level: string; tags: Record<string, string>; extra: { issues: string[] } };
      assert.deepEqual([ctx.level, ctx.tags.slug], ["warning", "kasparov-topalov-1999"]);
      assert.ok(ctx.extra.issues.length > 0);
      assert.equal(out.applied, false);
      assert.ok(out.issues.some((i) => /does not reach the FEN at ply 46/.test(i)), out.issues.join("; "));
      const after = (await db.$queryRaw<{ verifiedAt: Date }[]>(Prisma.sql`SELECT "verifiedAt" FROM chess_positions WHERE slug = 'kasparov-topalov-1999'`))[0]!;
      assert.equal(after.verifiedAt.getTime(), before.verifiedAt.getTime());
      assert.deepEqual(revalidated, []);
      const missing = await call(routes.verify!, "/api/admin/positions/no-such/verify", { params: { slug: "no-such" }, viewer: admin, body: {} });
      assert.equal(missing.res.status, 404);
    });

    it("ADM-6: every legend (hidden included) with the admin columns; keyset pages", async () => {
      const { res } = await call(routes.adminLegends!, "/api/admin/legends", { viewer: admin });
      assert.equal(res.status, 200, await res.clone().text());
      const rows = ok(AdminLegendsData).parse(await res.json()).data;
      const total = Number((await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM legends`))[0]!.n);
      assert.equal(rows.length, Math.min(total, 100));
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      const p1 = (await (await call(routes.adminLegends!, "/api/admin/legends?limit=2", { viewer: admin })).res.json()) as {
        data: { name: string }[];
        meta: { nextCursor: string };
      };
      const p2 = (await (await call(routes.adminLegends!, `/api/admin/legends?limit=2&cursor=${p1.meta.nextCursor}`, { viewer: admin })).res.json()) as {
        data: { name: string }[];
      };
      assert.deepEqual([...p1.data, ...p2.data].map((r) => r.name), rows.slice(0, 4).map((r) => r.name));
    });
  });

  // ── INT-R ──────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("INT-R POST /api/internal/revalidate", () => {
    it("without the token → 401; a bad tag → 400; the tags → revalidated", async () => {
      const body = { v: 1, tags: ["openings", "opening:italian-game", "catalog-version"] };
      assert.equal((await call(routes.revalidate!, "/api/internal/revalidate", { body })).res.status, 401);
      const wrong = await call(routes.revalidate!, "/api/internal/revalidate", { body, headers: { "x-internal-token": "wrong" } });
      assert.equal(wrong.res.status, 401);
      const bad = await call(routes.revalidate!, "/api/internal/revalidate", {
        body: { v: 1, tags: ["Openings!"] },
        headers: { "x-internal-token": INTERNAL_SECRET },
      });
      assert.equal(bad.res.status, 400);
      const good = await call(routes.revalidate!, "/api/internal/revalidate", { body, headers: { "x-internal-token": INTERNAL_SECRET } });
      assert.equal(good.res.status, 200, await good.res.clone().text());
      assert.deepEqual(ok(RevalidateResult).parse(await good.res.json()).data.revalidated, body.tags);
      assert.deepEqual(revalidated, body.tags);
      assert.equal(good.statements, 0, "no database access");
    });
  });

  // ── Legacy (§12.2) ─────────────────────────────────────────────────────────────────────────────────────────────
  describe("Legacy", () => {
    it("the dead featured-position route and libraries are gone", () => {
      for (const f of ["app/api/chess-positions/featured/route.ts", "lib/featured-positions.ts", "lib/featured-position-types.ts"]) {
        assert.equal(existsSync(path.join(WEB, f)), false, f);
      }
    });

    it("the five legacy admin writes purge the catalogue in after() (one line each)", () => {
      const files: [string, number][] = [
        ["app/api/legends/create/route.ts", 1],
        ["app/api/legends/[id]/route.ts", 2],
        ["app/api/chess-positions/create/route.ts", 1],
        ["app/api/chess-positions/[id]/route.ts", 2],
        ["app/api/scraper/positions/import/route.ts", 1],
      ];
      for (const [file, writes] of files) {
        const src = readFileSync(path.join(WEB, file), "utf8");
        assert.equal(src.match(/after\(\(\) => revalidateCatalog\(/g)?.length ?? 0, writes, file);
        assert.match(src, /import \{ requireAdmin \}|validateScraperApiKey/, `${file} still checks the admin`);
      }
    });

    it("the legacy admin delete keeps a legend with lessons (409, row kept, also when a lesson lands mid-delete) and deletes one without", async () => {
      const { deleteLegendUnlessLessons, legendHasLessonsMessage } = await import("@/lib/catalog/legend-delete.server");
      const owner = (await db.$queryRaw<{ id: bigint; n: number }[]>(Prisma.sql`
        SELECT "legendId" AS id, count(*)::int AS n FROM lessons GROUP BY "legendId" ORDER BY "legendId" LIMIT 1`))[0];
      assert.ok(owner, "the from-zero database holds the J7 lesson");
      assert.deepEqual(await deleteLegendUnlessLessons(prisma, owner.id), { deleted: false, lessons: owner.n });
      assert.equal(await prisma.legend.count({ where: { id: owner.id } }), 1, "the legend is kept");
      assert.match(legendHasLessonsMessage(1), /has 1 lesson\. Unpublish or move it/);
      // The race: the count saw no lesson, then the delete meets the real foreign key (P2003) → still a refusal.
      let first = true;
      const racing = { legend: prisma.legend, lesson: { count: async (a: { where: { legendId: bigint } }) => (first ? ((first = false), 0) : prisma.lesson.count(a)) } };
      assert.deepEqual(await deleteLegendUnlessLessons(racing as never, owner.id), { deleted: false, lessons: owner.n });
      assert.equal(await prisma.legend.count({ where: { id: owner.id } }), 1);
      // A legend without lessons is deleted.
      const stamp = Date.now();
      const temp = (await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
        INSERT INTO legends ("referenceId", name, era, "shortDescription", "isActive", "isVisible", "updatedAt")
        VALUES (${`cp8del${stamp}aaaaaaaaaaaaaaa`.slice(0, 25)}, ${`P8 Delete ${stamp}`}, 'Modern Era', 'test row', true, false, now())
        RETURNING id`))[0]!;
      assert.deepEqual(await deleteLegendUnlessLessons(prisma, temp.id), { deleted: true });
      assert.equal(await prisma.legend.count({ where: { id: temp.id } }), 0);
    });

    it("GET /api/position/[referenceId] stays until the legacy page's parity gate (IC §4.1); /api/legends/* admin routes keep Clerk", async () => {
      assert.equal(existsSync(path.join(WEB, "app/api/position/[referenceId]/route.ts")), true);
      const { classify } = (await import(path.join(WEB, "lib/auth/route-classes/index.ts"))) as { classify: (p: string) => unknown };
      const kind = (p: string) => {
        const c = classify(p);
        return typeof c === "string" ? c : (c as { kind?: string; class?: string }).kind ?? (c as { class?: string }).class;
      };
      for (const p of ["/api/legends/create", "/api/legends/search", "/api/legends/cabcdefghijklmnopqrstuvwx"]) {
        assert.notEqual(kind(p), "api_no_clerk", p);
      }
    });
  });
});
