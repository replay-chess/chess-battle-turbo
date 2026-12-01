// The queue's server-render data (phase-09 plan §5.3 queue row, §8.3): the position of the day is the matchmaker's
// (`resolveBucket` over the same pool), the standard start without a usable pool, and the pool rating from the viewer.
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { before, describe, it } from "node:test";
import { positionOfTheDay } from "@repo/game-core/matchmaking/position-of-day";
import type { LegendPoolEntry } from "@repo/game-core/matchmaking/types";
import type { EffectiveRating } from "@repo/game-core/rating/seed";

// queue-initial.server.ts starts with `import "server-only"`, which only Next.js resolves.
const STUB = "data:text/javascript,export%20%7B%7D";
if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({ resolve: (s, c, n) => (s === "server-only" ? { url: STUB, shortCircuit: true } : n(s, c)) });
}

type Mod = typeof import("./queue-initial.server");
let mod: Mod;
before(async () => {
  mod = await import("./queue-initial.server");
});

const entry = (slug: string, name: string): LegendPoolEntry => ({
  slug,
  fen: `8/8/8/8/8/8/8/K6k w - - 0 ${slug.length}`,
  name,
  event: "Paris Opera",
  year: 1858,
  sideToMove: "w",
  afterLabel: "After 9…b5",
  startPly: 17,
  header: name,
  prefixSan: [],
  prefixStartMoveNo: 1,
  legendSide: "w",
  balanceCp: 40,
});
const POOL = [entry("cpos00000000000000000001", "Morphy vs Allies"), entry("cpos00000000000000000002", "Anderssen vs Kieseritzky"), entry("cpos00000000000000000003", "Byrne vs Fischer")];
const NOW = Date.parse("2026-11-18T12:00:00Z");

const rating = (pool: EffectiveRating["pool"], value: number, games: number): EffectiveRating => ({
  pool,
  rating: value,
  rd: 120,
  volatility: 0.06,
  games,
  peak: null,
  seededFrom: null,
  updatedAt: null,
  source: "row",
});
const viewer = (ratings?: EffectiveRating[]) => ({
  user: { name: "knightowl_88", avatarUrl: null } as never,
  ...(ratings ? { ratings } : {}),
});

describe("queueInitialOf", () => {
  it("previews the matchmaker's position of the day for pos=legend", () => {
    const init = mod.queueInitialOf(viewer(), { tc: "5+3", pos: "legend", color: "random" }, NOW, POOL);
    const pod = positionOfTheDay(NOW, POOL);
    assert.equal(init.preview?.slug, pod.slug);
    assert.equal(init.preview?.fen, pod.fen);
    assert.deepEqual(Object.keys(init.preview!).sort(), ["afterLabel", "event", "fen", "name", "sideToMove", "slug", "year"]);
  });

  it("uses the standard start for pos=start and without a usable pool (as the matchmaker does)", () => {
    assert.equal(mod.queueInitialOf(viewer(), { tc: "5+3", pos: "start", color: "white" }, NOW, POOL).preview, null);
    assert.equal(mod.queueInitialOf(viewer(), { tc: "5+3", pos: "legend", color: "white" }, NOW, POOL.slice(0, 2)).preview, null);
  });

  it("takes the preset's pool rating, provisional under five games, 1500 without one", () => {
    const v = viewer([rating("BULLET", 1_402.4, 30), rating("BLITZ", 1_184.2, 2)]);
    const blitz = mod.queueInitialOf(v, { tc: "3+2", pos: "start", color: "random" }, NOW, POOL);
    assert.equal(blitz.me.rating, "1184?");
    assert.equal(blitz.me.ratingValue, 1_184);
    assert.equal(mod.queueInitialOf(v, { tc: "1+0", pos: "start", color: "random" }, NOW, POOL).me.rating, "1402");
    const rapid = mod.queueInitialOf(v, { tc: "15+10", pos: "start", color: "random" }, NOW, POOL);
    assert.equal(rapid.me.ratingValue, 1_500);
    assert.equal(rapid.me.rating, "1500?");
    assert.equal(blitz.me.name, "knightowl_88");
    assert.equal(blitz.me.initials, "KN");
  });
});
