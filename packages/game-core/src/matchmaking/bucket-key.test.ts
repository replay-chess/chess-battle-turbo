// Bucket keys (phase-09 plan 8.2.2, 12.1).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { TC_PRESET_KEYS } from "../rules/timeClass";
import { bucketKey, groupOf, resolveBucket } from "./bucket-key";
import { positionOfTheDay } from "./position-of-day";

const POOL = ["opera-game", "immortal-game", "evergreen-game", "game-of-the-century"].map((slug) => ({ slug, fen: "x" }));
const NOW = Date.UTC(2026, 10, 18, 9);

describe("bucket keys", () => {
  it("the group is the preset's pool (30+0 is rapid)", () => {
    assert.deepEqual(
      TC_PRESET_KEYS.map(groupOf),
      ["bullet", "bullet", "blitz", "blitz", "blitz", "blitz", "rapid", "rapid", "rapid"],
    );
  });

  it("group and start are in the key; presets of one group share it", () => {
    assert.equal(bucketKey({ preset: "5+3", start: "start" }), "blitz:std");
    assert.equal(bucketKey({ preset: "3+2", start: "start" }), "blitz:std");
    assert.equal(bucketKey({ preset: "1+0", start: "start" }), "bullet:std");
    assert.equal(bucketKey({ preset: "30+0", start: "legend", slug: "opera-game" }), "rapid:legend:opera-game");
    assert.notEqual(bucketKey({ preset: "5+3", start: "start" }), bucketKey({ preset: "5+3", start: "legend", slug: "opera-game" }));
    assert.throws(() => bucketKey({ preset: "5+3", start: "legend" }));
  });

  it("the e2eRun prefix only when given", () => {
    assert.equal(bucketKey({ preset: "5+3", start: "start", e2eRun: "run-42_a" }), "run-42_a:blitz:std");
    assert.equal(bucketKey({ preset: "5+3", start: "start", e2eRun: null }), "blitz:std");
    assert.equal(bucketKey({ preset: "5+3", start: "start", e2eRun: "" }), "blitz:std");
  });

  it("the legend slug comes from the position of the day", () => {
    const b = resolveBucket({ preset: "5+3", start: "legend", now: NOW, pool: POOL, e2eRun: "r1" });
    const pod = positionOfTheDay(NOW, POOL);
    assert.equal(b.key, `r1:blitz:legend:${pod.slug}`);
    assert.equal(b.position, pod);
    assert.equal(b.start, "legend");
    assert.equal(b.group, "blitz");
    const std = resolveBucket({ preset: "5+3", start: "start", now: NOW, pool: POOL });
    assert.deepEqual(std, { key: "blitz:std", group: "blitz", start: "start", position: null });
  });

  it("falls back to the standard start when the legend pool is too small", () => {
    const b = resolveBucket({ preset: "10+0", start: "legend", now: NOW, pool: POOL.slice(0, 2) });
    assert.deepEqual(b, { key: "rapid:std", group: "rapid", start: "start", position: null });
  });
});
