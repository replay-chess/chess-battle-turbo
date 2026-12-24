/**
 * The native apps' two Play reads through the real route() handlers on a real Postgres (docs/native/analysis/
 * 10-play-puzzles-tournaments.md B1, B2): `GET /api/play/hub` answers what `/play` renders (the page's own loader, so
 * the same cards and no spoiler) plus the open human game, and `GET /api/play/legend/{slug}/resume` finds the viewer's
 * unfinished practice game and nobody else's. Both: member only, `private, no-store`, 404 with their flag off, no write.
 *
 * Skipped unless TEST_DATABASE_URL is set. A throwaway Docker Postgres with the seeded catalogue ONLY.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { SPOILER_KEYS } from "@repo/contracts/http/catalog";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { GameCreateResponse } from "@repo/contracts/http/games";
import { LegendResumeData, PlayHubData } from "@repo/contracts/http/play-hub";
import { Prisma } from "@repo/db";
import { createLiveGame } from "@repo/db/games";
import type { Viewer } from "@/lib/auth/viewer";
import type { RouteHandler } from "@/lib/api/route";
import { installTestDeps, jsonOf, noParams, request } from "../helpers/route-harness";
import { nonMember, trainWorld, type Member } from "./train/train-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const KT = "kasparov-topalov-1999";
const FLAGS_ON = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", FLAGS_OVERRIDE: "play-hub-v3:on,learn-v3:on" };

describe("GET /api/play/hub and /api/play/legend/{slug}/resume (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = trainWorld(url ?? "");
  const saved: Record<string, string | undefined> = {};
  const members: Member[] = [];
  let hub: RouteHandler, resume: RouteHandler, create: RouteHandler, checkpoint: RouteHandler;

  before(async () => {
    for (const k of Object.keys(FLAGS_ON)) saved[k] = process.env[k];
    Object.assign(process.env, FLAGS_ON);
    await w.setup();
    hub = (await import("@/app/api/play/hub/route")).GET as RouteHandler;
    resume = (await import("@/app/api/play/legend/[slug]/resume/route")).GET as RouteHandler;
    create = (await import("@/app/api/games/route")).POST as RouteHandler;
    checkpoint = (await import("@/app/api/games/[ref]/checkpoint/route")).POST as RouteHandler;
    await w.db.user.upsert({
      where: { code: "CHESS_BOT_001" },
      create: { code: "CHESS_BOT_001", googleId: "bot_system_user", email: "bot@replaychess.local", name: "Chess Bot" },
      update: {},
    });
  });
  beforeEach(() => {
    process.env.FLAGS_OVERRIDE = FLAGS_ON.FLAGS_OVERRIDE;
  });
  after(async () => {
    const ids = members.map((m) => m.id);
    await w.db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "gameId" IN (SELECT id FROM games WHERE "creatorId" = ANY(${ids}::bigint[]))`);
    await w.db.$executeRaw(Prisma.sql`DELETE FROM idempotency_keys WHERE "userId" = ANY(${ids}::bigint[])`);
    await w.db.game.deleteMany({ where: { creatorId: { in: ids } } });
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await w.teardown();
  });

  const member = async (label: string) => {
    const m = await w.member(label);
    members.push(m);
    return m;
  };

  async function call(handler: RouteHandler, path: string, m: Member | null, init: { params?: Record<string, string>; body?: unknown; viewer?: Viewer } = {}) {
    const t = installTestDeps({
      userId: m ? `user_${m.ref}` : null,
      viewer: m ? (init.viewer ?? w.viewerOf(m)) : null,
      env: { ROUTE_VALIDATE_RESPONSES: "1" },
      clock: Date.now(),
    });
    try {
      const headers = { "content-type": "application/json", "Idempotency-Key": w.uuid() };
      const res = await handler(
        request(path, init.body === undefined ? {} : { method: "POST", headers, body: JSON.stringify(init.body) }),
        noParams(init.params ?? {}),
      );
      return { res, json: res.status === 204 ? null : await jsonOf(res) };
    } finally {
      t.restore();
    }
  }
  const resumeOf = async (m: Member, slug = KT) =>
    ok(LegendResumeData).parse((await call(resume, `/api/play/legend/${slug}/resume`, m, { params: { slug } })).json).data.gameRef;

  it("the hub: the page's own data, no spoiler, the live game with the viewer's colour, the server's clock", async () => {
    const m = await member("hub");
    const before = Date.now();
    const { res, json } = await call(hub, "/api/play/hub", m);
    assert.equal(res.status, 200, JSON.stringify(json));
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    const data = ok(PlayHubData).parse(json).data;
    assert.equal(data.legendPractice, true);
    assert.ok(data.positions.some((p) => p.slug === KT && p.name === "Kasparov vs Topalov"), data.positions.map((p) => p.slug).join(","));
    const text = JSON.stringify(json);
    for (const key of [...SPOILER_KEYS, m.email, String(m.id)]) assert.ok(!text.includes(`"${key}"`), key);
    assert.equal(data.liveGame, null);
    assert.ok(data.serverNow >= before && data.serverNow <= Date.now());

    const { loadHub } = await import("@/features/play/hub/load-hub.server");
    const { getFlags } = await import("@/lib/flags");
    const t = installTestDeps({ clock: Date.now() });
    try {
      const page = await loadHub(w.viewerOf(m), await getFlags(w.viewerOf(m)), {}, new Date());
      assert.deepEqual(data.positions, page.positions, "the cards /play renders");
      assert.deepEqual([data.pod, data.ratedSlugs, data.ratings], [page.pod, page.ratedSlugs, page.ratings]);
    } finally {
      t.restore();
    }

    const friend = await member("hubfriend");
    const g = await createLiveGame(w.db, {
      mode: "FRIEND",
      creatorId: friend.id,
      white: { userId: friend.id, name: friend.name, rating: 1500 },
      black: { userId: m.id, name: m.name, rating: 1500 },
      status: "IN_PROGRESS",
      startingFen: START,
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      expiresAt: new Date(Date.now() + 3_600_000),
      now: new Date(),
    });
    const live = ok(PlayHubData).parse((await call(hub, "/api/play/hub", m)).json).data.liveGame;
    assert.deepEqual(live, { ref: g.ref, mode: "FRIEND", status: "IN_PROGRESS", color: "b", opponentName: friend.name });
  });

  it("resume: null, then the open game at any ply count, never another member's; a new game request returns it (N7)", async () => {
    const m = await member("resume");
    const other = await member("resumeother");
    assert.equal(await resumeOf(m), null);
    const body = { mode: "LEGEND_BOT", start: { kind: "legend_position", slug: KT }, entry: "catalogue" };
    const made = await call(create, "/api/games", m, { body });
    assert.equal(made.res.status, 201, JSON.stringify(made.json));
    const ref = ok(GameCreateResponse).parse(made.json).data.game.ref;
    assert.equal(await resumeOf(m), ref);
    assert.equal(await resumeOf(other), null, "another member's game is never shown");
    const cp = await call(checkpoint, `/api/games/${ref}/checkpoint`, m, {
      params: { ref },
      body: { rev: 2, moves: ["d1d4", "c5d4"], clocksMs: [299_000, 298_000], assists: { hints: 0, undos: 0 } },
    });
    assert.equal(cp.res.status, 204, JSON.stringify(cp.json));
    assert.equal(await resumeOf(m), ref, "a started game too");
    for (const reason of ["new", "next"]) {
      const again = await call(create, "/api/games", m, { body: { ...body, reason } });
      assert.equal(ok(GameCreateResponse).parse(again.json).data.game.ref, ref, `reason ${reason}: the open game, not a second one`);
    }
    await w.db.$executeRaw(Prisma.sql`UPDATE games SET status = 'ABORTED' WHERE "referenceId" = ${ref}`);
    assert.equal(await resumeOf(m), null);
  });

  it("401 signed out; 402 for a non-member; 404 with the flag off, for an unknown position; 400 for a bad slug", async () => {
    const m = await member("gate");
    const paths = [
      [hub, "/api/play/hub", {}, "play-hub-v3"],
      [resume, `/api/play/legend/${KT}/resume`, { slug: KT }, "learn-v3"],
    ] as const;
    for (const [handler, path, params, flag] of paths) {
      assert.equal((await call(handler, path, null, { params })).res.status, 401, path);
      const lapsed = await call(handler, path, m, { params, viewer: nonMember(w, m) });
      assert.equal(lapsed.res.status, 402, path);
      assert.equal(ErrorEnvelope.parse(lapsed.json).error.code, "subscription_required");
      process.env.FLAGS_OVERRIDE = `play-hub-v3:on,learn-v3:on,${flag}:off`;
      assert.equal((await call(handler, path, m, { params })).res.status, 404, `${path}: ${flag} off`);
      process.env.FLAGS_OVERRIDE = FLAGS_ON.FLAGS_OVERRIDE;
    }
    assert.equal((await call(resume, "/api/play/legend/no-such-position/resume", m, { params: { slug: "no-such-position" } })).res.status, 404);
    assert.equal((await call(resume, "/api/play/legend/Not_A_Slug/resume", m, { params: { slug: "Not_A_Slug" } })).res.status, 400);
  });
});
