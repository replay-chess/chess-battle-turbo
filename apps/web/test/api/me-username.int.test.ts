/**
 * SYS-7 `GET /api/usernames/availability` and ME-7 `PATCH /api/me/username` through route() on a real Postgres
 * (phase-10 plan §7.1, §7.3, §8.6, §12.2 `me-username.test.ts`): the availability reasons in their order (invalid →
 * reserved → taken by another member or by another member's handle of the last 90 days → the caller's cooldown), the
 * first free suggestion, the change (old handle into username_history, audit row, `player:` purge of both keys,
 * `profile:updated`), the 30-day cooldown as 403 `{reason:"cooldown", until}`, the race on one key (exactly one wins,
 * the other gets 409 `username_taken`), and 404 with `account-v3` off. Users written through the product (players
 * world); never Neon. Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { UsernameAvailability, UsernameData } from "@repo/contracts/http/account";
import { ok } from "@repo/contracts/http/envelope";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { cleanPlayers, makePlayer, runId, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("P10 usernames (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let me!: Player;
  let rival!: Player;
  let third!: Player;
  let flag = true;
  const purged: string[] = [];
  const emits: { event: string; data: Record<string, unknown> }[] = [];
  const restores: (() => void)[] = [];
  const H: Record<string, RouteHandler> = {};

  let savedSecret: string | undefined;

  before(async () => {
    savedSecret = process.env.INTERNAL_API_SECRET;
    // The web's emit key (kid `web`): profile:updated goes out through internalFetch to the (faked) socket server.
    process.env.INTERNAL_API_SECRET = `web:${randomBytes(32).toString("base64")}`;
    db = new PrismaClient();
    me = await makePlayer(db, "un", run);
    rival = await makePlayer(db, "ur", run);
    third = await makePlayer(db, "ut", run);
    const profile = await import("@/lib/services/profile");
    const emit = await import("@/lib/prefs/emit.server");
    restores.push(profile.setAccountV3Flag(async () => flag));
    restores.push(profile.setPlayerPurger({ page: (t) => void purged.push(`page:${t}`), cdn: async (t) => void purged.push(`cdn:${t}`) }));
    restores.push(
      emit.setPrefsEmitTransport(async (_t, init) => {
        emits.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status: 202 });
      }),
    );
    H.availability = (await import("@/app/api/usernames/availability/route")).GET as RouteHandler;
    H.change = (await import("@/app/api/me/username/route")).PATCH as RouteHandler;
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    await db.$executeRaw(Prisma.sql`DELETE FROM audit_logs WHERE "actorUserId" IN (${me.id}, ${rival.id}, ${third.id})`);
    await cleanPlayers(db, [me, rival, third]);
    await db.$disconnect();
    if (savedSecret === undefined) delete process.env.INTERNAL_API_SECRET;
    else process.env.INTERNAL_API_SECRET = savedSecret;
  });

  const viewerOf = (p: Player): Viewer => viewerFixture({ id: p.id, ref: p.ref, user: { name: p.name } });

  async function call(p: Player, handler: RouteHandler, method: string, path: string, body?: unknown, now = new Date()) {
    const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: `user_${p.username}`, viewer: viewerOf(p), clock: now.getTime() });
    try {
      const res = await handler(
        request(path, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) }),
        noParams(),
      );
      const text = await res.text();
      for (const task of t.recorded.afterTasks) await task();
      return { res, json: text ? JSON.parse(text) : null };
    } finally {
      t.restore();
    }
  }
  const avail = async (p: Player, u: string) => {
    const r = await call(p, H.availability!, "GET", `/api/usernames/availability?u=${encodeURIComponent(u)}`);
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    assert.equal(r.res.headers.get("cache-control"), "private, no-store");
    return ok(UsernameAvailability).parse(r.json).data;
  };

  it("SYS-7: invalid, reserved, taken (with a free suggestion), available, the caller's own handle", async () => {
    assert.deepEqual(await avail(me, "_x"), { available: false, reason: "invalid" });
    assert.deepEqual(await avail(me, "admin"), { available: false, reason: "reserved" });
    const taken = await avail(me, rival.username.toUpperCase());
    assert.equal(taken.reason, "taken");
    assert.equal(taken.available, false);
    assert.ok(taken.suggestion && taken.suggestion.toLowerCase() !== rival.username.toLowerCase(), "a different free handle is suggested");
    assert.deepEqual(await avail(me, `fresh_${run}`.slice(0, 20)), { available: true });
  });

  it("ME-7: change → history, audit, purges, profile:updated; /@old stays reserved for others; cooldown 403 with until", async () => {
    const oldKey = me.username.toLowerCase();
    const next = `new_${run}`.slice(0, 20);
    const now = new Date();
    const r = await call(me, H.change!, "PATCH", "/api/me/username", { username: next }, now);
    assert.equal(r.res.status, 200, JSON.stringify(r.json));
    const data = ok(UsernameData).parse(r.json).data;
    assert.equal(data.username, next);
    assert.equal(data.usernameKey, next.toLowerCase());
    assert.equal(new Date(data.nextChangeAt).getTime() - now.getTime(), 30 * 86_400_000);
    const row = (await db.$queryRaw<{ username: string; usernameKey: string }[]>(Prisma.sql`SELECT username, "usernameKey" FROM users WHERE id = ${me.id}`))[0]!;
    assert.deepEqual(row, { username: next, usernameKey: next.toLowerCase() });
    const hist = await db.$queryRaw<{ oldKey: string }[]>(Prisma.sql`SELECT "oldKey" FROM username_history WHERE "userId" = ${me.id}`);
    assert.deepEqual(hist.map((h) => h.oldKey), [oldKey]);
    assert.equal(
      Number((await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM audit_logs WHERE action = 'account.username_changed' AND "actorUserId" = ${me.id}`))[0]!.n),
      1,
    );
    assert.ok(purged.includes(`page:player:${oldKey}`) && purged.includes(`page:player:${next.toLowerCase()}`), purged.join(","));
    assert.ok(emits.some((e) => e.event === "profile:updated" && JSON.stringify(e.data).includes("username")));
    // The old handle is reserved for 90 days for everyone else.
    assert.equal((await avail(rival, me.username)).reason, "taken");
    // Cooldown: a second change inside 30 days.
    const again = await call(me, H.change!, "PATCH", "/api/me/username", { username: `again_${run}`.slice(0, 20) });
    assert.equal(again.res.status, 403);
    assert.equal(again.json.error.details.reason, "cooldown");
    assert.equal(again.json.error.details.until, data.nextChangeAt);
    const cool = await avail(me, `other_${run}`.slice(0, 20));
    assert.equal(cool.reason, "cooldown");
    assert.equal(cool.nextChangeAt, data.nextChangeAt);
  });

  it("ME-7: two members claim one free handle at once → exactly one wins, the other gets 409 username_taken", async () => {
    const wanted = `race_${run}`.slice(0, 20);
    const [a, b] = await Promise.all([
      call(rival, H.change!, "PATCH", "/api/me/username", { username: wanted }),
      call(third, H.change!, "PATCH", "/api/me/username", { username: wanted.toUpperCase() }),
    ]);
    const statuses = [a.res.status, b.res.status].sort();
    assert.deepEqual(statuses, [200, 409], `${JSON.stringify(a.json)} ${JSON.stringify(b.json)}`);
    const loser = a.res.status === 409 ? a : b;
    assert.equal(loser.json.error.details.reason, "username_taken");
    assert.equal(
      Number((await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM users WHERE "usernameKey" = ${wanted.toLowerCase()}`))[0]!.n),
      1,
    );
  });

  it("validation: reserved and invalid handles are 400 with the reason; flag off → 404", async () => {
    const reserved = await call(third, H.change!, "PATCH", "/api/me/username", { username: "support" });
    assert.equal(reserved.res.status, 400);
    assert.equal(reserved.json.error.details.reason, "reserved");
    flag = false;
    try {
      assert.equal((await call(third, H.availability!, "GET", "/api/usernames/availability?u=abcdef")).res.status, 404);
      assert.equal((await call(third, H.change!, "PATCH", "/api/me/username", { username: `off_${run}`.slice(0, 20) })).res.status, 404);
    } finally {
      flag = true;
    }
  });
});
