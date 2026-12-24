/**
 * ME-12a/b `POST /api/me/blocks`, `DELETE /api/me/blocks/{u}` (phase-10 plan §7.3, §4.2 "Note on blocking", §12.2) on a
 * real Postgres:
 *   - a block is one row (idempotent: a second POST keeps the first `blockedAt`), 201; self → 400 `{reason:"self"}`;
 *     unknown → 404; DELETE → 204 whether or not a block existed;
 *   - `blocks:changed {username, blocked}` goes to the BLOCKER's room only, through `/internal/emit` (captured at the
 *     transport, after the response: `after()`), never to the blocked player;
 *   - a block hides Challenge both ways (PLY-7 for each side), and `isBlockedEitherWay` (P9's challenge accept check)
 *     sees it from both sides;
 *   - `GET /api/me/blocks` (docs/native 11 B5): the caller's own blocks, newest first, in keyset pages;
 *   - `account-v3` off → 404.
 * The socket half (the matchmaker never pairs a blocked pair) is apps/web-socket/test/queue-blocks.int.test.ts.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { PlayerViewer } from "@repo/contracts/http/players";
import { BlockData, BlockListItem } from "@repo/contracts/http/profile";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { rawDb } from "@/lib/games/snapshot.server";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { cleanPlayers, makePlayer, runId, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("P10 blocks (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let a!: Player;
  let b!: Player;
  let restoreFlag: () => void = () => undefined;
  let restoreEmit: () => void = () => undefined;
  let flagOn = true;
  const emits: { event: string; targets: { userRef: string }[]; data: Record<string, unknown> }[] = [];
  const H: Record<string, RouteHandler> = {};
  let savedRing: string | undefined;

  before(async () => {
    // The emit is signed with kid `web` (P2's internalFetch); the transport is captured, so no socket server is needed.
    savedRing = process.env.INTERNAL_API_SECRET;
    process.env.INTERNAL_API_SECRET = `web:${randomBytes(32).toString("base64")}`;
    db = new PrismaClient();
    a = await makePlayer(db, "ba", run);
    b = await makePlayer(db, "bb", run);
    const profile = await import("@/lib/services/profile");
    restoreFlag = profile.setAccountV3Flag(async () => flagOn);
    restoreEmit = profile.setBlocksEmitTransport(async (_target, init) => {
      emits.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ delivered: 1 }), { status: 202 });
    });
    H.create = (await import("@/app/api/me/blocks/route")).POST as RouteHandler;
    H.list = (await import("@/app/api/me/blocks/route")).GET as RouteHandler;
    H.remove = (await import("@/app/api/me/blocks/[username]/route")).DELETE as RouteHandler;
    H.viewer = (await import("@/app/api/players/[username]/me/route")).GET as RouteHandler;
  });

  after(async () => {
    restoreFlag();
    restoreEmit();
    if (savedRing === undefined) delete process.env.INTERNAL_API_SECRET;
    else process.env.INTERNAL_API_SECRET = savedRing;
    await cleanPlayers(db, [a, b]);
    await db.$disconnect();
  });

  const viewerOf = (p: Player): Viewer => viewerFixture({ id: p.id, ref: p.ref, user: { name: p.name } });

  async function call(handler: RouteHandler, init: { path: string; method: string; body?: unknown; params?: Record<string, string> }, viewer: Viewer) {
    const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: `user_${viewer.ref}`, viewer, clock: Date.now() });
    try {
      const res = await handler(
        request(init.path, {
          method: init.method,
          ...(init.body !== undefined ? { body: JSON.stringify(init.body), headers: { "content-type": "application/json" } } : {}),
        }),
        noParams(init.params ?? {}),
      );
      const text = await res.text();
      for (const task of t.recorded.afterTasks) await task();
      return { res, text };
    } finally {
      t.restore();
    }
  }

  const blocks = async () =>
    db.$queryRaw<{ blockerId: bigint; blockedId: bigint; createdAt: Date }[]>(Prisma.sql`SELECT "blockerId", "blockedId", "createdAt" FROM user_blocks
      WHERE "blockerId" IN (${a.id}, ${b.id}) OR "blockedId" IN (${a.id}, ${b.id})`);

  it("block: 201, one row, idempotent; the emit goes to the blocker's room only; Challenge hides both ways", async () => {
    const first = await call(H.create!, { path: "/api/me/blocks", method: "POST", body: { username: b.username.toUpperCase() } }, viewerOf(a));
    assert.equal(first.res.status, 201, first.text);
    const data = ok(BlockData).parse(JSON.parse(first.text)).data;
    assert.equal(data.username, b.username);
    const again = await call(H.create!, { path: "/api/me/blocks", method: "POST", body: { username: b.username } }, viewerOf(a));
    assert.equal(again.res.status, 201);
    assert.equal(ok(BlockData).parse(JSON.parse(again.text)).data.blockedAt, data.blockedAt, "the first block's time");
    const rows = await blocks();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.blockerId, a.id);
    assert.equal(rows[0]!.blockedId, b.id);
    assert.ok(emits.length >= 1);
    for (const e of emits) {
      assert.equal(e.event, "blocks:changed");
      assert.deepEqual(e.targets, [{ userRef: a.ref }], "the blocker's own room only");
      assert.deepEqual(e.data, { v: 1, username: b.username, blocked: true });
    }
    const fromA = await call(H.viewer!, { path: `/api/players/${b.username}/me`, method: "GET", params: { username: b.username } }, viewerOf(a));
    const fromB = await call(H.viewer!, { path: `/api/players/${a.username}/me`, method: "GET", params: { username: a.username } }, viewerOf(b));
    const va = ok(PlayerViewer).parse(JSON.parse(fromA.text)).data;
    const vb = ok(PlayerViewer).parse(JSON.parse(fromB.text)).data;
    assert.equal(va.canChallenge, false);
    assert.equal(va.blocked, true);
    assert.equal(vb.canChallenge, false, "the blocked player cannot challenge the blocker");
    assert.equal(vb.access, "limited", "and sees the private card");
    assert.equal(vb.blocked, false, "the block is never revealed");
    const { isBlockedEitherWay } = await import("@/lib/services/profile");
    const { prisma } = await import("@/lib/prisma");
    assert.equal(await isBlockedEitherWay(rawDb(prisma), b.id, a.id), true);
    assert.equal(await isBlockedEitherWay(rawDb(prisma), a.id, b.id), true);
  });

  it("self → 400 reason self; unknown → 404", async () => {
    const self = await call(H.create!, { path: "/api/me/blocks", method: "POST", body: { username: a.username } }, viewerOf(a));
    assert.equal(self.res.status, 400);
    assert.equal(ErrorEnvelope.parse(JSON.parse(self.text)).error.details?.reason, "self");
    const unknown = await call(H.create!, { path: "/api/me/blocks", method: "POST", body: { username: `zz_${run}` } }, viewerOf(a));
    assert.equal(unknown.res.status, 404);
  });

  it("unblock: 204, the row is gone, blocks:changed {blocked:false}; a second DELETE is still 204", async () => {
    emits.length = 0;
    const r = await call(H.remove!, { path: `/api/me/blocks/${b.username}`, method: "DELETE", params: { username: b.username } }, viewerOf(a));
    assert.equal(r.res.status, 204);
    assert.equal((await blocks()).length, 0);
    assert.deepEqual(emits.map((e) => e.data), [{ v: 1, username: b.username, blocked: false }]);
    const twice = await call(H.remove!, { path: `/api/me/blocks/${b.username}`, method: "DELETE", params: { username: b.username } }, viewerOf(a));
    assert.equal(twice.res.status, 204);
    assert.equal(emits.length, 1, "nothing removed, nothing emitted");
    const vb = await call(H.viewer!, { path: `/api/players/${a.username}/me`, method: "GET", params: { username: a.username } }, viewerOf(b));
    assert.equal(ok(PlayerViewer).parse(JSON.parse(vb.text)).data.canChallenge, true);
  });

  it("GET lists the caller's own blocks, newest first, in pages; a suspended player can still be unblocked", async () => {
    const others: Player[] = [];
    try {
      for (const tag of ["l1", "l2", "l3"]) others.push(await makePlayer(db, tag, run));
      for (const [i, p] of others.entries()) {
        await db.$executeRaw(Prisma.sql`INSERT INTO user_blocks ("blockerId", "blockedId", "createdAt") VALUES (${a.id}, ${p.id}, ${new Date(Date.UTC(2026, 0, 1 + i))})`);
      }
      await db.$executeRaw(Prisma.sql`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES (${b.id}, ${a.id})`);
      await db.$executeRaw(Prisma.sql`UPDATE users SET "isActive" = false WHERE id = ${others[2]!.id}`);
      const page = async (query: string, viewer = viewerOf(a)) => {
        const r = await call(H.list!, { path: `/api/me/blocks${query}`, method: "GET" }, viewer);
        assert.equal(r.res.status, 200, r.text);
        const body = JSON.parse(r.text) as { data: unknown[]; meta: { nextCursor: string | null } };
        return { items: body.data.map((x) => BlockListItem.parse(x)), next: body.meta.nextCursor };
      };
      const one = await page("?limit=2");
      assert.deepEqual(one.items.map((i) => i.username), [others[2]!.username, others[1]!.username]);
      assert.equal(one.items[0]!.blockedAt, "2026-01-03T00:00:00.000Z");
      assert.ok(one.next);
      const two = await page(`?limit=2&cursor=${encodeURIComponent(one.next)}`);
      assert.deepEqual([two.items.map((i) => i.username), two.next], [[others[0]!.username], null]);
      assert.deepEqual((await page("", viewerOf(b))).items.map((i) => i.username), [a.username], "b's list holds b's blocks only");
      const bad = await call(H.list!, { path: "/api/me/blocks?cursor=nope", method: "GET" }, viewerOf(a));
      assert.equal(bad.res.status, 400);
    } finally {
      await db.$executeRaw(Prisma.sql`DELETE FROM user_blocks WHERE "blockerId" IN (${a.id}, ${b.id})`);
      await cleanPlayers(db, others);
    }
  });

  it("account-v3 off → 404", async () => {
    flagOn = false;
    try {
      const r = await call(H.create!, { path: "/api/me/blocks", method: "POST", body: { username: b.username } }, viewerOf(a));
      assert.equal(r.res.status, 404);
    } finally {
      flagOn = true;
    }
  });
});
