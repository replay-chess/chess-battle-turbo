// A1 `GET /api/search` and A1m `GET /api/me/search` on a real Postgres (phase-11 plan §12.2 rows "GET /api/search",
// "GET /api/me/search", §7.3, §8.10, D16): the real handlers through route(), the P11 catalogue adapter over the seeded
// legends, legend positions and 3,641 openings, Next's real Data Cache (test/helpers/next-data-cache.ts), the real
// limiter, and a throwaway member whose games are written by the P3 review seed (packages/db/seed/review.ts: the design
// game against tal_fan_77, the Opera game, the legend games and 35 real CC0 Lichess games).
//   - public: 400 for q of 1 and 65 characters and for types=game; SearchResponse; public-static headers; no Set-Cookie;
//     0 statements with warm loaders; a request carrying a session cookie gets the same bytes;
//   - member: 401 signed out; no-store; the member's own games by opponent name (with the review link), another member
//     sees none of them; one statement on warm loaders; 429 after 60 in a minute (search-user).
// Skipped unless TEST_DATABASE_URL is set. Local Postgres only (the host is checked).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as nodeModule from "node:module";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { SearchResponse, type SearchResult } from "@repo/contracts/http/search";
import { searchEndpoints } from "@repo/contracts/http/registry/search";
import type { RouteDeps } from "@/lib/api/context";
import type { RouteHandler } from "@/lib/api/route";
import { installNextDataCache, type InstalledDataCache } from "../helpers/next-data-cache";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { routeStatements } from "../helpers/query-counter";

// Phase 11 routes answer only with their switch on (lib/p11/api-gate.ts, FIX-1): on here; the off case is tested below.
process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";

const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});

const url = process.env.TEST_DATABASE_URL;
if (url) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: local Postgres only`);
  Object.assign(process.env, { DATABASE_URL: url, DIRECT_URL: url });
}

const bodyOf = async (res: Response) => SearchResponse.parse(((await res.json()) as { data: unknown }).data).results;

describe("GET /api/search, GET /api/me/search on Postgres (plan §12.2)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  let PUBLIC: RouteHandler;
  let ME: RouteHandler;
  let cache: InstalledDataCache;
  const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  const people = {
    member: { email: `search-ct-m-${run}@example.test`, clerkId: `user_searchct_m_${run}`, id: 0n, ref: "" },
    other: { email: `search-ct-o-${run}@example.test`, clerkId: `user_searchct_o_${run}`, id: 0n, ref: "" },
  };
  let gameRef = "";
  let abortedRef = "";

  const dataCache = async (): Promise<Partial<RouteDeps>> => {
    const { unstable_cache } = await import("next/cache");
    return { dataCache: (fn, keyParts, options) => unstable_cache(fn, keyParts, options) };
  };

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    for (const [k, p] of Object.entries(people)) {
      const u = await db.user.create({
        data: { googleId: p.clerkId, email: p.email, name: `Search ${k} ${run}`.slice(0, 40), code: `S${k[0]}${run}`.slice(0, 12).toUpperCase() },
        select: { id: true, referenceId: true },
      });
      p.id = u.id;
      p.ref = u.referenceId;
    }
    // The member's games, written by the product's review seed (real PGNs, finished states, the GAME vs tal_fan_77).
    const { runReviewSeed } = await import("@repo/db/seed/review");
    const seeded = await runReviewSeed(db, { apply: true, memberEmail: people.member.email, resetProgress: false });
    gameRef = seeded.refs.GAME!;
    assert.ok(gameRef, "the seed's GAME");
    // An aborted game against "tal_fan_abort", through the product's live writers (createLiveGame, abortGame): it has an
    // endedAt but no result, and no list shows it (FIX-1, verify-1 correctness 4).
    const { createLiveGame, INITIAL_FEN } = await import("@repo/db/games");
    const { abortGame } = await import("@repo/db/live");
    const live = await createLiveGame(db, {
      mode: "ONLINE",
      creatorId: people.member.id,
      white: { userId: people.member.id, name: "Search member", rating: 1400 },
      black: { userId: people.other.id, name: "tal_fan_abort", rating: 1500 },
      startingFen: INITIAL_FEN,
      initialTimeSeconds: 180,
      incrementSeconds: 2,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    abortedRef = live.ref;
    assert.equal((await abortGame(db, { gameId: live.id, abortedBy: "timeout", endedAt: new Date() })).aborted, true);
    cache = installNextDataCache();
    ({ GET: PUBLIC } = (await import("@/app/api/search/route")) as unknown as { GET: RouteHandler });
    ({ GET: ME } = (await import("@/app/api/me/search/route")) as unknown as { GET: RouteHandler });
  });

  after(async () => {
    cache?.uninstall();
    const { clearMemberGames } = await import("@repo/db/seed/review");
    await clearMemberGames(db, people.member.email);
    if (abortedRef) await db.game.deleteMany({ where: { referenceId: abortedRef } });
    await db.user.deleteMany({ where: { email: { in: [people.member.email, people.other.email] } } });
    await db.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  it("NEXT_PUBLIC_PUBLIC_V3 off: both answer 404 not_found, no statement, even for a signed-in member", async () => {
    const viewer = viewerFixture({ id: people.member.id, ref: people.member.ref, clerkUserId: people.member.clerkId });
    const t = installTestDeps({ userId: people.member.clerkId, viewer });
    process.env.NEXT_PUBLIC_PUBLIC_V3 = "off";
    try {
      for (const res of [await PUBLIC(request("/api/search?q=kasparov"), noParams()), await ME(request("/api/me/search?q=tal_fan"), noParams())]) {
        assert.equal(res.status, 404);
        assert.equal(((await res.json()) as { error: { code: string } }).error.code, "not_found");
      }
      assert.equal(t.recorded.logs.filter((l) => l.message === "api").length, 0, "route() never ran: no statement, no limiter");
      assert.equal(t.recorded.rateLimitCalls.length, 0);
    } finally {
      process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";
      t.restore();
    }
  });

  it("the handlers are the registry's specs", () => {
    const pub = (PUBLIC as unknown as { spec: typeof searchEndpoints.public }).spec;
    const me = (ME as unknown as { spec: typeof searchEndpoints.me }).spec;
    assert.equal(pub.cache, "public-static");
    assert.deepEqual(pub.publicStatic, searchEndpoints.public.publicStatic);
    assert.deepEqual(me.rateLimit, searchEndpoints.me.rateLimit);
  });

  it("public: 400 for q of 1 and 65 characters and for types=game", async () => {
    const t = installTestDeps();
    try {
      for (const q of ["k", "k".repeat(65)]) assert.equal((await PUBLIC(request(`/api/search?q=${q}`), noParams())).status, 400, q);
      const res = await PUBLIC(request("/api/search?q=tal&types=game"), noParams());
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "validation_failed");
    } finally {
      t.restore();
    }
  });

  it("public: catalogue hits, public-static headers, no Set-Cookie, 0 statements warm, the same bytes with a session cookie", async () => {
    const t = installTestDeps({ overrides: await dataCache() });
    try {
      const cold = await PUBLIC(request("/api/search?q=kasparov&limit=6"), noParams());
      assert.equal(cold.status, 200);
      const results = await bodyOf(cold);
      assert.equal(results[0]?.type, "legend");
      assert.equal(results[0]?.title, "Garry Kasparov");
      assert.ok(results.some((r) => r.type === "position" && r.title === "Garry Kasparov vs Veselin Topalov" && r.fen));
      assert.ok(results.every((r) => r.type !== "game"));

      const warm = await PUBLIC(request("/api/search?q=kasparov&limit=6"), noParams());
      assert.equal(routeStatements(t.recorded), 0, "0 statements with warm loaders");
      assert.equal(warm.headers.get("cache-control"), "public, max-age=0, must-revalidate");
      assert.equal(warm.headers.get("vercel-cdn-cache-control"), "public, s-maxage=300, stale-while-revalidate=86400");
      assert.match(warm.headers.get("vercel-cache-tag") ?? "", /\bcatalog\b/);
      assert.equal(warm.headers.get("set-cookie"), null);
      const plain = await warm.text();

      const withCookie = await PUBLIC(
        request("/api/search?q=kasparov&limit=6", { headers: { cookie: "__session=eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzEifQ.c2ln; __client_uat=1763500000" } }),
        noParams(),
      );
      assert.equal(await withCookie.text(), plain, "the answer never depends on cookies");
      assert.equal(t.recorded.authCalls, 0, "the public route never asks for a session");

      const pages = await bodyOf(await PUBLIC(request("/api/search?q=pricing"), noParams()));
      assert.deepEqual(pages[0], { type: "page", ref: "pricing", title: "Pricing", subtitle: "One plan, $5 a month", href: "/pricing" });
      const help = await bodyOf(await PUBLIC(request("/api/search?q=fair%20use"), noParams()));
      assert.equal(help[0]?.type, "help");
      assert.equal(help[0]?.href, "/help#fair-use", "the help center's answers are in the index");
      const openings = await bodyOf(await PUBLIC(request("/api/search?q=C20&types=opening"), noParams()));
      assert.ok(openings.length > 0 && openings.every((r) => r.type === "opening" && r.subtitle.startsWith("C20")));
      assert.equal(routeStatements(t.recorded), 0, "openings are filtered from the cached volumes");
    } finally {
      t.restore();
    }
  });

  it("member: 401 signed out", async () => {
    const t = installTestDeps();
    try {
      assert.equal((await ME(request("/api/me/search?q=tal"), noParams())).status, 401);
    } finally {
      t.restore();
    }
  });

  it("member: their own games by opponent name (review link), no-store, one statement on warm loaders", async () => {
    const viewer = viewerFixture({ id: people.member.id, ref: people.member.ref, clerkUserId: people.member.clerkId });
    const t = installTestDeps({ userId: people.member.clerkId, viewer, overrides: await dataCache() });
    try {
      await ME(request("/api/me/search?q=tal_fan&limit=10"), noParams());
      const res = await ME(request("/api/me/search?q=tal_fan&limit=10"), noParams());
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      const games = (await bodyOf(res)).filter((r: SearchResult) => r.type === "game");
      assert.ok(games.length >= 1, "the design game against tal_fan_77");
      const design = games.find((g) => g.ref === gameRef);
      assert.ok(design, "GAME is found by its opponent's name");
      // Fix round 11 item 4: the opponent's rating in brackets (the name does not say it).
      assert.match(design.title, /^vs tal_fan_77 \(\d{3,4}\)$/);
      assert.equal(design.href, `/review/${gameRef}`);
      assert.match(design.subtitle, /^(Won|Lost|Drawn) · \d{1,2} [A-Z][a-z]{2} \d{4}$/);
      assert.equal(routeStatements(t.recorded), 1, "the member's games: one statement");
      assert.ok(!games.some((g) => g.ref === abortedRef), "an aborted game is never a result");
      assert.ok(games.every((g) => /^(Won|Lost|Drawn) · /.test(g.subtitle)), "only finished games");
      // An opponent name with a LIKE wildcard matches literally.
      const literal = (await bodyOf(await ME(request("/api/me/search?q=tal%25fan&limit=10"), noParams()))).filter((r) => r.type === "game");
      assert.deepEqual(literal, []);
    } finally {
      t.restore();
    }
  });

  it("member: another member never sees them", async () => {
    const viewer = viewerFixture({ id: people.other.id, ref: people.other.ref, clerkUserId: people.other.clerkId });
    const t = installTestDeps({ userId: people.other.clerkId, viewer, overrides: await dataCache() });
    try {
      const results = await bodyOf(await ME(request("/api/me/search?q=tal_fan&limit=10"), noParams()));
      assert.deepEqual(results.filter((r) => r.type === "game"), []);
    } finally {
      t.restore();
    }
  });

  it("member: 429 after 60 searches in a minute (the real limiter, search-user)", async () => {
    const { checkRateLimit } = await import("@/lib/rate-limit-db");
    const viewer = viewerFixture({ id: people.other.id, ref: people.other.ref, clerkUserId: people.other.clerkId });
    const t = installTestDeps({ userId: people.other.clerkId, viewer, overrides: { ...(await dataCache()), checkRateLimit } });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 61; i++) statuses.push((await ME(request(`/api/me/search?q=pricing${i % 3}`), noParams())).status);
      assert.deepEqual(statuses.slice(0, 60), Array(60).fill(200));
      assert.equal(statuses[60], 429);
      const res = await ME(request("/api/me/search?q=pricing"), noParams());
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "rate_limited");
      assert.ok(Number(res.headers.get("retry-after")) >= 1);
    } finally {
      t.restore();
    }
  });
});
