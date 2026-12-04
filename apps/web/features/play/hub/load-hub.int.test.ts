/**
 * The hub's first paint on a real Postgres (phase-09 plan §5.3 hub row, §4.1 states): the practice positions that
 * `seed:content` wrote (read through the P8 seam's uncached reader, the same rows `practicePositions()` caches), the
 * remembered choices written by WP-H's `patchPreferences`, and a live human game written by P2's `createLiveGame`,
 * shaped by `buildHubInitial` as the page does. Proves: the Legend list holds real cards without spoilers; prefs
 * select the tab, the clock and the strength; the live game becomes the "Game in progress" banner and blocks Online;
 * with today's empty `LEGEND_POOL` the Online legend option is hidden; the props stay under the 25 kB budget.
 *
 * Skipped unless TEST_DATABASE_URL is set. A throwaway Docker Postgres ONLY (it creates and deletes its own users,
 * games and settings): never Neon, never production.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { createLiveGame } from "@repo/db/games";
import { getPreferences } from "@repo/domain/prefs/getPreferences";
import { patchPreferences } from "@repo/domain/prefs/patchPreferences";
import { LEGEND_POOL } from "@repo/game-core/matchmaking/legend-pool";
import { legendPoolUsable, positionOfTheDay } from "@repo/game-core/matchmaking/position-of-day";
import { rawDb } from "@/lib/games/snapshot.server";
import { readPracticePositions } from "@/lib/play/legend-source.read";
import { readLiveGameFor } from "@/lib/play/live-game";
import { SPOILER_KEYS } from "@/lib/play/legend-play";
import { buildHubInitial, type HubSources } from "./hub-data";
import { initialOverrides, resolveSelection } from "./hub-state";

const url = process.env.TEST_DATABASE_URL;
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

describe("the hub's first paint (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  const run = Date.now().toString(36);
  const ids: { me: bigint; friend: bigint } = { me: 0n, friend: 0n };
  const names = { me: `Hub Me ${run}`, friend: `Hub Friend ${run}` };

  const load = async (params: Record<string, string> = {}, flag = true) => {
    const now = new Date();
    const [practice, live, prefs] = await Promise.all([readPracticePositions(rawDb(db)), readLiveGameFor(rawDb(db), ids.me, now), getPreferences(rawDb(db), ids.me)]);
    const src: HubSources = {
      practice: practice.items,
      // learn-v3 off: the pre-P8 list (legend-source.p8.int.test.ts covers the P8 catalogue side).
      legendPractice: false,
      legendPool: LEGEND_POOL,
      legendPoolFlag: flag,
      liveGame: live ? { ref: live.ref, opponentName: live.opponentName } : null,
      prefs: { play: prefs.prefs.play, version: prefs.version, updatedAt: prefs.updatedAt },
      viewer: { ref: `hub-${run}`, name: names.me, avatarUrl: null, ratings: [], price: null },
      params,
      now,
    };
    return buildHubInitial(src, { positionOfTheDay, usable: legendPoolUsable, overrides: initialOverrides(params, prefs.prefs.play) });
  };

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    for (const who of ["me", "friend"] as const) {
      const u = await db.user.create({
        data: { googleId: `user_hub_${who}_${run}`, email: `hub-${who}-${run}@example.test`, name: names[who], code: `H${who.slice(0, 1)}${run.slice(-5)}`.toUpperCase() },
        select: { id: true },
      });
      ids[who] = u.id;
    }
  });

  after(async () => {
    const all = Object.values(ids);
    await db.game.deleteMany({ where: { OR: [{ whitePlayerId: { in: all } }, { blackPlayerId: { in: all } }, { creatorId: { in: all } }] } });
    await db.$executeRaw`DELETE FROM user_settings WHERE "userId" = ANY(${all})`;
    await db.user.deleteMany({ where: { id: { in: all } } });
    await db.$disconnect();
  });

  it("a member with nothing saved: Online, 5+3, the real practice positions, no live game, no legend option", async () => {
    const hub = await load();
    assert.ok(hub.positions.length >= 3, `seed:content practice positions: ${hub.positions.length}`);
    for (const p of hub.positions) {
      assert.match(p.name, / vs /);
      assert.match(p.sub, /(White|Black) to move$/);
      for (const k of SPOILER_KEYS) assert.ok(!(k in p), `${k} in a card`);
    }
    const json = JSON.stringify(hub);
    assert.ok(!/legendMove|"pgn"/.test(json), "no spoilers anywhere in the props");
    assert.ok(Buffer.byteLength(json) < 25_000, `HubInitial is ${Buffer.byteLength(json)} bytes`);
    assert.equal(hub.liveGame, null);
    // Today's generated pool is empty (fewer than 3 balanced positions): the Online tab offers the standard start only.
    assert.equal(LEGEND_POOL.length, 0);
    assert.equal(hub.pod, null);
    assert.deepEqual(hub.ratedSlugs, []);
    const sel = resolveSelection(hub.overrides, hub.prefs.play, { positions: hub.positions, legendPoolOn: hub.pod !== null, blitzRating: null });
    assert.deepEqual([sel.tab, sel.tc, sel.onlinePos, sel.color, sel.strength], ["online", "5+3", "start", "random", 1200]);
    assert.equal(sel.position?.slug, hub.positions[0]!.slug);
    assert.equal(hub.source, "nav");
    assert.equal(hub.legendPractice, false);
    // Every card carries its own clock (a hub preset for the seeded positions: 5+3, 10+0, 3+2).
    for (const p of hub.positions) assert.ok(p.tc === null || /^\d+\+\d+$/.test(p.tc), p.slug);
  });

  it("saved choices (patchPreferences) select the tab, the clock and the strength; the URL still wins", async () => {
    await patchPreferences(rawDb(db), ids.me, { play: { lastTab: "bot", tc: "3+2", botStrength: 1600, colorBot: "black" } });
    const hub = await load();
    assert.equal(hub.prefs.version >= 1, true);
    const ctx = { positions: hub.positions, legendPoolOn: hub.pod !== null, blitzRating: null };
    const sel = resolveSelection(hub.overrides, hub.prefs.play, ctx);
    assert.deepEqual([sel.tab, sel.tc, sel.strength, sel.color], ["bot", "3+2", 1600, "black"]);
    const deep = await load({ tab: "legend", tc: "10+0", position: hub.positions[1]!.slug });
    const s2 = resolveSelection(deep.overrides, deep.prefs.play, ctx);
    assert.deepEqual([s2.tab, s2.tc, s2.position?.slug], ["legend", "10+0", hub.positions[1]!.slug]);
    assert.equal(deep.source, "deeplink");
  });

  it("a live friend game (createLiveGame) is the banner's game, with the opponent's name", async () => {
    const g = await createLiveGame(rawDb(db), {
      mode: "FRIEND",
      creatorId: ids.friend,
      white: { userId: ids.friend, name: names.friend, rating: 1500 },
      black: { userId: ids.me, name: names.me, rating: 1500 },
      status: "IN_PROGRESS",
      startingFen: START,
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      expiresAt: new Date(Date.now() + 3_600_000),
      now: new Date(),
    });
    const hub = await load();
    assert.deepEqual(hub.liveGame, { ref: g.ref, opponentName: names.friend });
  });
});
