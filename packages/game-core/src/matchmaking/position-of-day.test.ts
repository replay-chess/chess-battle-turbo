// Position of the day (phase-09 plan 8.3, 12.1).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { fnv1a32 } from "./hash";
import { hashString } from "../bot/strength";
import { MIN_LEGEND_POOL, positionOfTheDay, utcDay } from "./position-of-day";

const POOL = ["opera-game", "immortal-game", "evergreen-game", "game-of-the-century", "kasparov-topalov"].map((slug) => ({
  slug,
}));
const DAY = 86_400_000;

describe("positionOfTheDay", () => {
  it("is the same all UTC day and follows the formula", () => {
    const morning = Date.UTC(2026, 10, 18, 0, 0, 0);
    const night = Date.UTC(2026, 10, 18, 23, 59, 59, 999);
    assert.equal(positionOfTheDay(morning, POOL), positionOfTheDay(night, POOL));
    assert.equal(positionOfTheDay(new Date(night), POOL), positionOfTheDay(morning, POOL));
    assert.equal(utcDay(night), "2026-11-18");
    assert.equal(positionOfTheDay(morning, POOL), POOL[fnv1a32("rc-pod:2026-11-18") % POOL.length]);
  });

  it("rotates across days", () => {
    const start = Date.UTC(2026, 0, 1);
    const seen = new Set<string>();
    for (let d = 0; d < 60; d++) seen.add(positionOfTheDay(start + d * DAY, POOL).slug);
    assert.ok(seen.size >= 4, `only ${seen.size} positions in 60 days`);
  });

  it("fails when the pool has fewer than 3 entries", () => {
    assert.equal(MIN_LEGEND_POOL, 3);
    assert.throws(() => positionOfTheDay(Date.now(), POOL.slice(0, 2)), /needs 3/);
    assert.throws(() => positionOfTheDay(Date.now(), []), /needs 3/);
    assert.doesNotThrow(() => positionOfTheDay(Date.now(), POOL.slice(0, 3)));
  });

  it("fnv1a32 is the same FNV-1a as the bot ladder's hashString", () => {
    for (const s of ["", "a", "rc-pod:2026-11-18", "cgame0000000000000000000001", "ü"]) assert.equal(fnv1a32(s), hashString(s));
  });
});
