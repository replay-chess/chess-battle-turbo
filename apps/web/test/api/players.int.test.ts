/**
 * The public player routes PLY-1…6 and the profile alias (phase-10 plan §7.1, §7.3, §9.1, §12.2 `players.test.ts`; D1,
 * D2) on a real Postgres with games PLAYED through the live writers (players-world.ts: real CC0 Lichess games, rated by
 * the socket's Glicko-2 module, over the last 90 days):
 *   - the same bytes for a guest and a signed-in caller, no Set-Cookie, the CDN headers and the `player:{key}` tag, and
 *     neither auth() nor the viewer read ever runs;
 *   - statement counts per §9.1 (header + one parallel batch on a data-cache miss; one statement per sub-resource);
 *   - a PRIVATE player: the limited projection on PLY-1, 403 `profile_private` on PLY-2…5;
 *   - a handle renamed in the last 90 days: 308 to the new handle (sub-path and query kept); an unknown one: 404;
 *   - rating history, games (page 1 total, page 2 only the cursor, `limit=0`), stats, milestones and search agree with
 *     the rows play wrote; `account-v3` off → 404 everywhere.
 * With P10_EXPLAIN_DIR set, `EXPLAIN (ANALYZE, BUFFERS)` of each statement is written there (logs/wp1 locally).
 * Skipped unless TEST_DATABASE_URL is set (throwaway local databases only).
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { MilestonesData, PlayerGamesData, PlayerPublic, PlayerSearchData, PlayerStatsDTO, RatingHistory } from "@repo/contracts/http/players";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { RouteDeps } from "@/lib/api/context";
import { installNextDataCache, type InstalledDataCache } from "../helpers/next-data-cache";
import { routeStatements } from "../helpers/query-counter";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { cleanPlayers, linkChesscom, makePlayer, playGames, runId, type PlayedGame, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
// eslint-disable-next-line turbo/no-undeclared-env-vars -- a local test switch (the EXPLAIN capture), never a build input
const EXPLAIN_DIR = process.env.P10_EXPLAIN_DIR;

describe("P10 public player routes (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let a!: Player;
  let b!: Player;
  let priv!: Player;
  let gamesA: PlayedGame[] = [];
  let restoreFlag: () => void = () => undefined;
  let flagOn = true;
  const h: Record<string, RouteHandler> = {};
  let cache!: InstalledDataCache;
  let dataCache!: Partial<RouteDeps>;

  before(async () => {
    // Next's real Data Cache (P11's helper): `getPublicPlayer` and the sub-resources' target read are cached under
    // `player:{key}` exactly as in production, so a warm call is measured as one.
    cache = installNextDataCache();
    const { unstable_cache } = await import("next/cache");
    dataCache = { dataCache: (fn, keyParts, options) => unstable_cache(fn, keyParts, options) };
    db = new PrismaClient();
    a = await makePlayer(db, "pa", run, { displayName: "Knight Owl" });
    b = await makePlayer(db, "pb", run);
    priv = await makePlayer(db, "pq", run, { visibility: "PRIVATE" });
    gamesA = await playGames(db, a, b, { count: 33, spacingDays: 2 });
    await playGames(db, priv, b, { count: 3, skip: 33 });
    await linkChesscom(db, a, 1179);
    await db.$executeRaw(Prisma.sql`INSERT INTO user_milestones ("userId", kind, key, title, detail, progress, target, "achievedAt", "updatedAt")
      VALUES (${a.id}, 'FIRST_REVIEW', '', 'First review', NULL, 1, 1, now() - interval '3 days', now()),
             (${a.id}, 'REVIEWS_100', '', '100 reviewed games', NULL, 12, 100, NULL, now())`);
    await db.$executeRaw(Prisma.sql`INSERT INTO username_history ("oldKey", "oldName", "userId", "changedAt")
      VALUES (${`old_${run}`}, ${`Old_${run}`}, ${a.id}, now() - interval '5 days')`);
    const { setAccountV3Flag } = await import("@/lib/services/profile");
    restoreFlag = setAccountV3Flag(async () => flagOn);
    h.get = (await import("@/app/api/players/[username]/route")).GET as RouteHandler;
    h.history = (await import("@/app/api/players/[username]/rating-history/route")).GET as RouteHandler;
    h.games = (await import("@/app/api/players/[username]/games/route")).GET as RouteHandler;
    h.stats = (await import("@/app/api/players/[username]/stats/route")).GET as RouteHandler;
    h.milestones = (await import("@/app/api/players/[username]/milestones/route")).GET as RouteHandler;
    h.search = (await import("@/app/api/players/search/route")).GET as RouteHandler;
    h.alias = (await import("@/app/api/profile/[referenceId]/route")).GET as RouteHandler;
  });

  after(async () => {
    restoreFlag();
    cache.uninstall();
    await cleanPlayers(db, [a, b, priv]);
    await db.$disconnect();
  });

  /** One call; `signedIn` installs a session and a viewer the public route must never read. */
  async function call(handler: RouteHandler, path: string, params: Record<string, string>, signedIn = false) {
    const t = installTestDeps({
      env: { ROUTE_VALIDATE_RESPONSES: "1" },
      clock: Date.now(),
      overrides: dataCache,
      ...(signedIn ? { userId: "user_b", viewer: viewerFixture({ id: b.id, ref: b.ref }) } : {}),
    });
    try {
      const res = await handler(request(path, signedIn ? { headers: { cookie: "__session=x; __client_uat=1" } } : {}), noParams(params));
      const text = await res.clone().text();
      return { res, text, statements: (() => { try { return routeStatements(t.recorded); } catch { return -1; } })(), auth: t.recorded.authCalls, viewers: t.recorded.viewerCalls };
    } finally {
      t.restore();
    }
  }

  it("PLY-1: the same bytes signed in and out, no Set-Cookie, the CDN headers and the player tag, no session read", async () => {
    const out = await call(h.get!, `/api/players/${a.username}`, { username: a.username });
    const signed = await call(h.get!, `/api/players/${a.username}`, { username: a.username }, true);
    assert.equal(out.res.status, 200, out.text);
    assert.equal(signed.text, out.text, "byte-identical bodies (D1)");
    for (const r of [out, signed]) {
      assert.equal(r.res.headers.get("set-cookie"), null);
      assert.equal(r.res.headers.get("cache-control"), "public, max-age=0, must-revalidate");
      assert.equal(r.res.headers.get("vercel-cdn-cache-control"), "public, s-maxage=60, stale-while-revalidate=300");
      assert.match(r.res.headers.get("vercel-cache-tag") ?? "", new RegExp(`(^|,)player:${a.username.toLowerCase()}(,|$)`));
      assert.equal(r.auth, 0, "auth() never runs on a public route");
      assert.equal(r.viewers, 0, "the viewer is never read");
    }
    const body = ok(PlayerPublic).parse(JSON.parse(out.text)).data;
    assert.equal(body.access, "full");
    assert.equal(body.player.displayName, "Knight Owl");
    assert.equal(body.player.ref, a.ref);
    assert.equal(body.player.gamesTotal, gamesA.length, "every finished Replay game");
    assert.equal(body.overview!.recentGames.length, 6);
    assert.deepEqual(
      body.overview!.recentGames.map((g) => g.ref),
      [...gamesA].sort((x, y) => y.endedAt.getTime() - x.endedAt.getTime()).slice(0, 6).map((g) => g.ref),
      "newest six",
    );
    const stored = await db.$queryRaw<{ rating: number; games: number }[]>(Prisma.sql`SELECT rating, games FROM player_ratings WHERE "userId" = ${a.id} AND pool = 'BLITZ'`);
    assert.equal(body.player.ratings.blitz?.rating, Math.round(stored[0]!.rating));
    assert.equal(body.player.ratings.blitz?.games, stored[0]!.games);
    assert.deepEqual(body.player.headline, { label: "Blitz", rating: Math.round(stored[0]!.rating) });
    assert.deepEqual(body.player.linked, [{ provider: "chesscom", username: a.username, rating: 1179 }]);
    assert.equal(body.overview!.defaultPool, "blitz");
    assert.ok(body.overview!.ratingHistory && body.overview!.ratingHistory.points.length >= 2);
    assert.equal(body.overview!.ratingHistory!.last, Math.round(stored[0]!.rating), "the series ends at the stored rating");
    assert.equal(body.overview!.strengths, null, "strengths are the owner's (never in the public body)");
    assert.equal(body.overview!.milestones[0]?.kind, "FIRST_REVIEW");
    assert.deepEqual(body.states, { newUser: false, notLinked: false });
    // §9.1: on a data-cache miss, the header then one parallel batch (ratings, rated rows, recent 6, counts, linked,
    // milestones, analysed count); the second caller is a data-cache hit (D2: 0 statements).
    assert.equal(out.statements, 8, "1 header + 7 in parallel");
    assert.equal(signed.statements, 0, "a warm public body costs no statement");
    // A purge of the player's tag (what a profile edit does) makes the next read a miss again.
    await cache.revalidateTag(`player:${a.username.toLowerCase()}`);
    const again = await call(h.get!, `/api/players/${a.username}`, { username: a.username });
    assert.equal(again.statements, 8);
  });

  it("PLY-1 private: the limited projection; PLY-2…5 answer 403 profile_private (no-store)", async () => {
    const r = await call(h.get!, `/api/players/${priv.username}`, { username: priv.username });
    const body = ok(PlayerPublic).parse(JSON.parse(r.text)).data;
    assert.equal(body.access, "limited");
    assert.equal(body.overview, null);
    assert.equal(body.player.bio, null);
    assert.equal(body.player.gamesTotal, null);
    assert.ok(body.player.ratings.blitz, "the rating stays");
    assert.equal(r.statements, 4, "1 header + 3 (ratings, rated rows, linked) on a miss");
    for (const [handler, sub] of [
      [h.history!, "rating-history"],
      [h.games!, "games"],
      [h.stats!, "stats"],
      [h.milestones!, "milestones"],
    ] as const) {
      const res = await call(handler, `/api/players/${priv.username}/${sub}`, { username: priv.username });
      assert.equal(res.res.status, 403, sub);
      assert.equal(res.res.headers.get("cache-control"), "private, no-store");
      assert.equal(ErrorEnvelope.parse(JSON.parse(res.text)).error.details?.reason, "profile_private", sub);
    }
  });

  it("a renamed handle answers 308 to the new one (sub-path and query kept); an unknown handle 404", async () => {
    const r = await call(h.games!, `/api/players/Old_${run}/games?result=win`, { username: `Old_${run}` });
    assert.equal(r.res.status, 308);
    assert.equal(r.res.headers.get("location"), `/api/players/${a.username}/games?result=win`);
    const top = await call(h.get!, `/api/players/old_${run}`, { username: `old_${run}` });
    assert.equal(top.res.status, 308);
    assert.equal(top.res.headers.get("location"), `/api/players/${a.username}`);
    const missing = await call(h.get!, `/api/players/nobody_${run}`, { username: `nobody_${run}` });
    assert.equal(missing.res.status, 404);
    assert.equal(missing.res.headers.get("cache-control"), "private, no-store");
  });

  it("PLY-2 rating history: ≤ 60 points from the rated rows, one statement with ?pool", async () => {
    await call(h.milestones!, `/api/players/${a.username}/milestones`, { username: a.username }); // warms the target
    const r = await call(h.history!, `/api/players/${a.username}/rating-history?pool=blitz`, { username: a.username });
    assert.equal(r.res.status, 200, r.text);
    const hist = ok(RatingHistory).parse(JSON.parse(r.text)).data;
    const rows = await db.$queryRaw<{ ratingAfter: number }[]>(Prisma.sql`SELECT "ratingAfter" FROM game_players
      WHERE "userId" = ${a.id} AND "timeClass" = 'BLITZ' AND "ratingAfter" IS NOT NULL AND "endedAt" > now() - interval '90 days' ORDER BY "endedAt"`);
    assert.equal(hist.pool, "blitz");
    assert.ok(hist.points.length >= 2 && hist.points.length <= 60);
    assert.equal(hist.last, rows[rows.length - 1]!.ratingAfter);
    assert.equal(hist.peak, Math.max(...rows.map((x) => x.ratingAfter), hist.first ?? 0));
    assert.equal(r.statements, 1);
    const def = await call(h.history!, `/api/players/${a.username}/rating-history`, { username: a.username });
    assert.equal(def.statements, 2, "no pool: the default-pool read, then the history");
  });

  it("PLY-3 games: Replay games newest first; page 1 total, page 2 only the cursor, limit=0 counts only", async () => {
    const p1 = await call(h.games!, `/api/players/${a.username}/games`, { username: a.username });
    assert.equal(p1.res.status, 200, p1.text);
    const env1 = JSON.parse(p1.text) as { data: unknown; meta: { nextCursor: string | null; total?: number } };
    const rows1 = PlayerGamesData.parse(env1.data);
    assert.equal(rows1.length, 30);
    assert.equal(env1.meta.total, gamesA.length);
    assert.ok(env1.meta.nextCursor);
    assert.equal(p1.statements, 2, "page + counts");
    const p2 = await call(h.games!, `/api/players/${a.username}/games?cursor=${env1.meta.nextCursor}`, { username: a.username });
    const env2 = JSON.parse(p2.text) as { data: unknown; meta: { nextCursor: string | null; total?: number } };
    assert.equal(PlayerGamesData.parse(env2.data).length, gamesA.length - 30);
    assert.equal(env2.meta.total, undefined, "later pages carry no total (AP-38)");
    assert.equal(env2.meta.nextCursor, null);
    assert.equal(p2.statements, 1);
    const wins = gamesA.filter((g) => g.memberResult === "win").length;
    const c = await call(h.games!, `/api/players/${a.username}/games?result=win&limit=0`, { username: a.username });
    const envC = JSON.parse(c.text) as { data: unknown[]; meta: { total?: number } };
    assert.equal(envC.data.length, 0);
    assert.equal(envC.meta.total, wins);
    assert.equal(c.statements, 1);
  });

  it("PLY-4 stats: the 90-day counts of the pool, one statement with ?pool", async () => {
    const r = await call(h.stats!, `/api/players/${a.username}/stats?pool=blitz`, { username: a.username });
    assert.equal(r.res.status, 200, r.text);
    const s = ok(PlayerStatsDTO).parse(JSON.parse(r.text)).data;
    const in90 = gamesA.filter((g) => g.endedAt.getTime() > Date.now() - 90 * 86_400_000);
    assert.equal(s.games, in90.length);
    assert.equal(s.wins, in90.filter((g) => g.memberResult === "win").length);
    assert.equal(s.draws, in90.filter((g) => g.memberResult === "draw").length);
    assert.equal(s.losses, in90.filter((g) => g.memberResult === "loss").length);
    assert.equal(s.enough, true);
    assert.ok(s.highlights.highest, "the pool's peak");
    assert.equal(r.statements, 1);
    // verify-1 C4: UTC instants on any host. The best win's date is its game's instant, and the statement's JSON dates
    // carry a Z (json_build_object on timestamp(3) has none, and `new Date` would read it as host-local time).
    const win = gamesA.find((g) => g.ref === s.highlights.bestWin?.gameRef);
    assert.ok(win, "the best win is one of the member's games");
    assert.equal(s.highlights.bestWin!.at, win.endedAt.toISOString());
    const { playerStatsSql } = await import("@/lib/data/player-stats");
    const [raw] = await db.$queryRaw<{ best_win: { at: string }; best_streak: { from: string; to: string } | null; rating: { peakAt: string | null } | null }[]>(
      playerStatsSql(a.id, "blitz", new Date(), false),
    );
    const stamps = [raw!.best_win.at, raw!.best_streak?.from, raw!.best_streak?.to, raw!.rating?.peakAt].filter((x): x is string => !!x);
    assert.ok(stamps.length >= 2 && stamps.every((x) => /Z$/.test(x)), stamps.join(","));
  });

  it("PLY-5 milestones and PLY-6 search", async () => {
    const m = await call(h.milestones!, `/api/players/${a.username}/milestones`, { username: a.username });
    const data = ok(MilestonesData).parse(JSON.parse(m.text)).data;
    assert.deepEqual(data.achieved.map((x) => x.kind), ["FIRST_REVIEW"]);
    assert.deepEqual(data.next.map((x) => [x.kind, x.progress, x.target]), [["REVIEWS_100", 12, 100]]);
    assert.equal(m.statements, 1);
    const s = await call(h.search!, `/api/players/search?q=${a.username.slice(0, 3)}`, {});
    assert.equal(s.res.status, 200, s.text);
    const found = ok(PlayerSearchData).parse(JSON.parse(s.text)).data.items.map((x) => x.username);
    assert.ok(found.includes(a.username), "the prefix finds the player");
    assert.equal(s.res.headers.get("vercel-cdn-cache-control"), "public, s-maxage=300, stale-while-revalidate=300");
    assert.equal(s.statements, 1);
    const exact = await call(h.search!, `/api/players/search?q=${a.username.toUpperCase()}`, {});
    assert.equal(ok(PlayerSearchData).parse(JSON.parse(exact.text)).data.items[0]?.username, a.username, "case-insensitive, exact first");
  });

  it("the alias /api/profile/{ref} answers PLY-1's body with Deprecation: true", async () => {
    const r = await call(h.alias!, `/api/profile/${a.ref}`, { referenceId: a.ref });
    assert.equal(r.res.status, 200, r.text);
    assert.equal(r.res.headers.get("deprecation"), "true");
    const body = ok(PlayerPublic).parse(JSON.parse(r.text)).data;
    assert.equal(body.player.username, a.username);
  });

  it("account-v3 off: every public player route answers 404; the alias serves the legacy body", async () => {
    flagOn = false;
    try {
      for (const [handler, path, params] of [
        [h.get!, `/api/players/${a.username}`, { username: a.username }],
        [h.history!, `/api/players/${a.username}/rating-history`, { username: a.username }],
        [h.games!, `/api/players/${a.username}/games`, { username: a.username }],
        [h.stats!, `/api/players/${a.username}/stats`, { username: a.username }],
        [h.milestones!, `/api/players/${a.username}/milestones`, { username: a.username }],
        [h.search!, `/api/players/search?q=pa_`, {}],
      ] as const) {
        const r = await call(handler, path, params);
        assert.equal(r.res.status, 404, path);
      }
      const legacy = await call(h.alias!, `/api/profile/${a.ref}`, { referenceId: a.ref });
      assert.equal(legacy.res.status, 200, legacy.text);
      const body = JSON.parse(legacy.text) as { success: boolean; data: { user: { referenceId: string } } };
      assert.equal(body.success, true, "the legacy envelope");
      assert.equal(body.data.user.referenceId, a.ref);
      assert.equal(legacy.res.headers.get("cache-control"), "private, no-store");
    } finally {
      flagOn = true;
    }
  });

  it("EXPLAIN: the hot statements use their indexes (captured when P10_EXPLAIN_DIR is set)", async () => {
    const dal = await import("@/lib/data/players");
    const stats = await import("@/lib/data/player-stats");
    const since = new Date(Date.now() - 90 * 86_400_000);
    const plans: Record<string, Prisma.Sql> = {
      header: dal.playerHeaderSql(a.username.toLowerCase()),
      ratedRows: dal.ratedRowsSql(a.id, since, true, "blitz"),
      viewer: dal.viewerRelationSql(b.id, a.id),
      search: dal.playerSearchSql(a.username.slice(0, 4), 5, b.id, new Date()),
      stats: stats.playerStatsSql(a.id, "blitz", new Date(), true),
      milestones: dal.milestonesSql(a.id),
    };
    const out: string[] = [];
    for (const [name, sql] of Object.entries(plans)) {
      // As P3's archive test: with sequential scans disabled the statement must still have an index path (a small test
      // table may otherwise be scanned by choice); the plan as the planner picks it is captured too.
      const [natural, forced] = await db.$transaction(async (tx) => {
        const free = await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN (ANALYZE, BUFFERS) ${sql.text}`, ...sql.values);
        await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
        const idx = await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN ${sql.text}`, ...sql.values);
        return [free.map((r) => r["QUERY PLAN"]).join("\n"), idx.map((r) => r["QUERY PLAN"]).join("\n")];
      });
      out.push(`== ${name}\n${sql.text}\n-- as planned:\n${natural}\n-- seqscan off:\n${forced}\n`);
      assert.doesNotMatch(forced, /Seq Scan on (game_players|users|user_blocks|player_ratings|user_milestones)\b/, `${name}: no index path\n${forced}`);
    }
    if (EXPLAIN_DIR) {
      mkdirSync(EXPLAIN_DIR, { recursive: true });
      writeFileSync(join(EXPLAIN_DIR, "explain-players.txt"), out.join("\n"));
    }
  });
});
