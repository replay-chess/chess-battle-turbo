/**
 * PLY-7 `GET /api/players/{u}/me` and PLY-8 `GET /api/me/players/search` (phase-10 plan §7.3, §8.7, §8.8, §12.2
 * `players-me.test.ts`; D4, D8) on a real Postgres with games played through the live writers (players-world.ts):
 *   - the head-to-head counts the viewer's own rows against the target (`game_players_h2h_idx`), the last five games
 *     and the review link; ONE statement after the target (data-cached under `player:{key}`);
 *   - a member viewer gets a presence ticket that the socket's verifier accepts for exactly this pair;
 *   - the target blocked the viewer: `access: limited`, no Challenge, no ticket, no h2h, and nothing in the body says why;
 *     the viewer blocked the target: full access, `blocked: true`, Challenge hidden;
 *   - a non-member: no ticket, no h2h, no Challenge (the trial CTA); self: relation `self`;
 *   - `private, no-store`; PLY-8 leaves out players who blocked the viewer; `account-v3` off → 404.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { ok } from "@repo/contracts/http/envelope";
import { PlayerSearchData, PlayerViewer } from "@repo/contracts/http/players";
import { parseSocketKeyRing } from "@repo/contracts/socket/token";
import { verifyPresenceTicket } from "@repo/domain/presence/ticket";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { routeStatements } from "../helpers/query-counter";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { cleanPlayers, makePlayer, playGames, runId, type PlayedGame, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const SECRET = `t1:${randomBytes(32).toString("base64")}`;

describe("P10 per-viewer player routes (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let me!: Player;
  let rival!: Player;
  let blocker!: Player;
  let blockedByMe!: Player;
  let games: PlayedGame[] = [];
  let restoreFlag: () => void = () => undefined;
  let flagOn = true;
  let VIEWER!: RouteHandler;
  let SEARCH!: RouteHandler;
  const savedSecret = process.env.SOCKET_TOKEN_SECRET;

  before(async () => {
    process.env.SOCKET_TOKEN_SECRET = SECRET;
    db = new PrismaClient();
    me = await makePlayer(db, "mv", run);
    rival = await makePlayer(db, "mr", run);
    blocker = await makePlayer(db, "mb", run);
    blockedByMe = await makePlayer(db, "mx", run);
    games = await playGames(db, me, rival, { count: 7, spacingDays: 1 });
    await playGames(db, me, blocker, { count: 2, skip: 7 });
    await db.$executeRaw(Prisma.sql`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES (${blocker.id}, ${me.id}), (${me.id}, ${blockedByMe.id})`);
    const { setAccountV3Flag } = await import("@/lib/services/profile");
    restoreFlag = setAccountV3Flag(async () => flagOn);
    VIEWER = (await import("@/app/api/players/[username]/me/route")).GET as RouteHandler;
    SEARCH = (await import("@/app/api/me/players/search/route")).GET as RouteHandler;
  });

  after(async () => {
    restoreFlag();
    if (savedSecret === undefined) delete process.env.SOCKET_TOKEN_SECRET;
    else process.env.SOCKET_TOKEN_SECRET = savedSecret;
    await cleanPlayers(db, [me, rival, blocker, blockedByMe]);
    await db.$disconnect();
  });

  const viewerOf = (p: Player, member = true): Viewer =>
    viewerFixture({
      id: p.id,
      ref: p.ref,
      user: { name: p.name },
      entitlement: member ? {} : { member: false, state: "lapsed", trial: { used: true, eligible: false }, neverPaid: false },
    });

  async function get(handler: RouteHandler, path: string, params: Record<string, string>, viewer: Viewer) {
    const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: `user_${viewer.ref}`, viewer, clock: Date.now() });
    try {
      const res = await handler(request(path), noParams(params));
      return { res, text: await res.text(), statements: routeStatements(t.recorded) };
    } finally {
      t.restore();
    }
  }

  it("h2h on the viewer's rows, the last five, the review link; a ticket the socket verifies; one statement + the target", async () => {
    const r = await get(VIEWER, `/api/players/${rival.username}/me`, { username: rival.username }, viewerOf(me));
    assert.equal(r.res.status, 200, r.text);
    assert.equal(r.res.headers.get("cache-control"), "private, no-store");
    const v = ok(PlayerViewer).parse(JSON.parse(r.text)).data;
    assert.equal(v.relation, "member");
    assert.equal(v.access, "full");
    assert.equal(v.canChallenge, true);
    assert.equal(v.blocked, false);
    const w = games.filter((g) => g.memberResult === "win").length;
    const d = games.filter((g) => g.memberResult === "draw").length;
    assert.deepEqual([v.h2h!.w, v.h2h!.d, v.h2h!.l], [w, d, games.length - w - d]);
    const newest = [...games].sort((x, y) => y.endedAt.getTime() - x.endedAt.getTime());
    assert.deepEqual(v.h2h!.recent.map((x) => x.gameRef), newest.slice(0, 5).map((g) => g.ref));
    assert.equal(v.h2h!.last?.href, `/review/${newest[0]!.ref}`);
    // verify-1 C4: the dates are UTC instants on any host (timestamp(3) columns leave json_build_object without a zone,
    // which `new Date` would read as host-local time): the DTO equals the games' instants and the SQL's JSON says Z.
    assert.deepEqual(v.h2h!.recent.map((x) => x.playedAt), newest.slice(0, 5).map((g) => g.endedAt.toISOString()));
    const { viewerRelationSql } = await import("@/lib/data/players");
    const [raw] = await db.$queryRaw<{ recent: { endedAt: string }[] }[]>(viewerRelationSql(me.id, rival.id));
    assert.ok(raw!.recent.length > 0 && raw!.recent.every((x) => /Z$/.test(x.endedAt)), JSON.stringify(raw!.recent[0]));
    assert.match(v.h2h!.last!.summary, /^Last game (today|yesterday|[A-Z][a-z]{2} \d+): you (won|lost|drew)/);
    const verified = verifyPresenceTicket(v.presenceTicket, parseSocketKeyRing(SECRET), { watcher: me.ref, target: rival.ref, now: new Date() });
    assert.equal(verified.ok, true, "the socket accepts the ticket for this pair");
    assert.equal(verifyPresenceTicket(v.presenceTicket, parseSocketKeyRing(SECRET), { watcher: rival.ref, target: me.ref, now: new Date() }).ok, false);
    assert.equal(r.statements, 2, "the target header (data cache miss here) + ONE relation statement");
  });

  it("the target blocked the viewer: limited, no Challenge, no ticket, no h2h, nothing revealing the block", async () => {
    const r = await get(VIEWER, `/api/players/${blocker.username}/me`, { username: blocker.username }, viewerOf(me));
    const v = ok(PlayerViewer).parse(JSON.parse(r.text)).data;
    assert.deepEqual(v, { relation: "member", access: "limited", canChallenge: false, blocked: false, presenceTicket: null, h2h: null });
  });

  it("the viewer blocked the target: full access, blocked, Challenge hidden, no ticket", async () => {
    const r = await get(VIEWER, `/api/players/${blockedByMe.username}/me`, { username: blockedByMe.username }, viewerOf(me));
    const v = ok(PlayerViewer).parse(JSON.parse(r.text)).data;
    assert.equal(v.access, "full");
    assert.equal(v.blocked, true);
    assert.equal(v.canChallenge, false);
    assert.equal(v.presenceTicket, null);
  });

  it("a non-member: no ticket, no h2h, no Challenge; self: relation self", async () => {
    const r = await get(VIEWER, `/api/players/${rival.username}/me`, { username: rival.username }, viewerOf(me, false));
    const v = ok(PlayerViewer).parse(JSON.parse(r.text)).data;
    assert.equal(v.relation, "non_member");
    assert.equal(v.presenceTicket, null);
    assert.equal(v.h2h, null);
    assert.equal(v.canChallenge, false);
    const self = await get(VIEWER, `/api/players/${me.username}/me`, { username: me.username }, viewerOf(me));
    assert.equal(ok(PlayerViewer).parse(JSON.parse(self.text)).data.relation, "self");
  });

  it("PLY-8 leaves out players who blocked the viewer (one statement); account-v3 off → 404", async () => {
    const mine = await get(SEARCH, `/api/me/players/search?q=${blocker.username}`, {}, viewerOf(me));
    assert.deepEqual(ok(PlayerSearchData).parse(JSON.parse(mine.text)).data.items, [], "the blocker is invisible to the blocked viewer");
    const theirs = await get(SEARCH, `/api/me/players/search?q=${blocker.username}`, {}, viewerOf(rival));
    assert.deepEqual(ok(PlayerSearchData).parse(JSON.parse(theirs.text)).data.items.map((x) => x.username), [blocker.username]);
    assert.equal(mine.statements, 1);
    flagOn = false;
    try {
      assert.equal((await get(VIEWER, `/api/players/${rival.username}/me`, { username: rival.username }, viewerOf(me))).res.status, 404);
      assert.equal((await get(SEARCH, `/api/me/players/search?q=${rival.username}`, {}, viewerOf(me))).res.status, 404);
    } finally {
      flagOn = true;
    }
  });
});
