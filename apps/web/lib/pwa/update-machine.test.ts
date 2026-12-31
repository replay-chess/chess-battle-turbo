// lib/pwa/update-machine.ts (phase-11 plan §12.1 `update-machine.test.ts`, §8.8): every transition; in_game → ready on
// game over; Later never applies while a game is live; the 30 min poll throttle; the ChunkLoadError reload guard.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BUILD_POLL_EVERY_MS,
  CHUNK_RELOAD_GUARD_MS,
  chunkReloadAllowed,
  INITIAL_UPDATE,
  isNewBuild,
  pollDue,
  updateReducer,
  waitedBucket,
  type UpdateEvent,
  type UpdateState,
} from "./update-machine";

function run(s: UpdateState, events: UpdateEvent[], now = 10_000) {
  const effects: string[] = [];
  for (const e of events) {
    const out = updateReducer(s, e, now);
    s = out.state;
    effects.push(...out.effects.map((f) => f.type));
  }
  return { s, effects };
}

describe("detection", () => {
  it("idle → ready on each source, with a shown effect", () => {
    for (const source of ["sw", "poll", "socket"] as const) {
      const { s, effects } = run(INITIAL_UPDATE, [{ type: "detect", source, at: 1 }]);
      assert.equal(s.phase, "ready");
      assert.equal(s.source, source);
      assert.deepEqual(effects, ["shown"]);
    }
  });

  it("idle → in_game while a game is live; ready when it ends", () => {
    let { s } = run(INITIAL_UPDATE, [{ type: "live", ref: "g1" }, { type: "detect", source: "sw", at: 1, waiting: true }]);
    assert.equal(s.phase, "in_game");
    assert.equal(s.deferredInGame, true);
    ({ s } = run(s, [{ type: "live", ref: null }]));
    assert.equal(s.phase, "ready");
  });

  it("a second detection only records a waiting worker", () => {
    const { s, effects } = run(INITIAL_UPDATE, [
      { type: "detect", source: "poll", at: 1 },
      { type: "detect", source: "sw", at: 2, waiting: true },
    ]);
    assert.equal(s.source, "poll");
    assert.equal(s.waiting, true);
    assert.deepEqual(effects, ["shown"]);
  });

  it("a game that starts while the card shows turns it into the chip", () => {
    const { s } = run(INITIAL_UPDATE, [{ type: "detect", source: "sw", at: 1 }, { type: "live", ref: "g2" }]);
    assert.equal(s.phase, "in_game");
  });

  it("ChunkLoadError: ready and one reload outside a game; only the chip in a game", () => {
    assert.deepEqual(run(INITIAL_UPDATE, [{ type: "detect", source: "chunk", at: 1 }]).effects, ["shown", "reload_once_for_chunk"]);
    const inGame = run(INITIAL_UPDATE, [{ type: "live", ref: "g" }, { type: "detect", source: "chunk", at: 1 }]);
    assert.deepEqual(inGame.effects, ["shown"]);
    assert.equal(inGame.s.phase, "in_game");
  });
});

describe("Refresh", () => {
  it("with a waiting worker: drafts saved, SKIP_WAITING, then controllerchange reloads", () => {
    let { s, effects } = run(INITIAL_UPDATE, [{ type: "detect", source: "sw", at: 1_000, waiting: true }, { type: "refresh" }], 5_000);
    assert.equal(s.phase, "refreshing");
    assert.deepEqual(effects, ["shown", "save_drafts", "mark_later", "applied", "skip_waiting"]);
    ({ s, effects } = run(s, [{ type: "controllerchange" }]));
    assert.deepEqual(effects, ["reload"]);
  });

  it("without a waiting worker (poll, socket): reload at once", () => {
    const { effects } = run(INITIAL_UPDATE, [{ type: "detect", source: "poll", at: 1 }, { type: "refresh" }]);
    assert.deepEqual(effects.slice(-1), ["reload"]);
  });

  it("is refused while a game is live (the chip stays)", () => {
    const { s, effects } = run(INITIAL_UPDATE, [{ type: "detect", source: "sw", at: 1 }, { type: "later" }, { type: "live", ref: "g" }, { type: "refresh" }]);
    assert.equal(s.phase, "in_game");
    assert.equal(effects.includes("reload"), false);
    assert.equal(effects.includes("skip_waiting"), false);
  });

  it("another tab's controllerchange never reloads a tab in a live game", () => {
    const { s, effects } = run(INITIAL_UPDATE, [{ type: "live", ref: "g" }, { type: "controllerchange" }]);
    assert.deepEqual(effects, []);
    assert.equal(s.phase, "in_game");
  });
});

describe("Later", () => {
  it("ready → later (stored) → reopen → ready", () => {
    const first = run(INITIAL_UPDATE, [{ type: "detect", source: "sw", at: 1, waiting: true }, { type: "later" }]);
    assert.equal(first.s.phase, "later");
    assert.deepEqual(first.effects, ["shown", "mark_later", "later_chosen"]);
    const { s } = run(first.s, [{ type: "reopen" }]);
    assert.equal(s.phase, "ready");
  });

  it("applies on the next hard navigation, never while a game is live", () => {
    const later = run(INITIAL_UPDATE, [{ type: "detect", source: "sw", at: 1, waiting: true }, { type: "later" }]).s;
    assert.deepEqual(run(later, [{ type: "hard_navigation" }]).effects, ["skip_waiting"]);
    assert.deepEqual(run(later, [{ type: "live", ref: "g" }, { type: "hard_navigation" }]).effects, []);
  });

  it("Later from in_game is not a transition", () => {
    const s = run(INITIAL_UPDATE, [{ type: "live", ref: "g" }, { type: "detect", source: "sw", at: 1 }, { type: "later" }]).s;
    assert.equal(s.phase, "in_game");
  });
});

describe("helpers", () => {
  it("poll throttle: 30 min", () => {
    assert.equal(pollDue(null, 0), true);
    assert.equal(pollDue(0, BUILD_POLL_EVERY_MS - 1), false);
    assert.equal(pollDue(0, BUILD_POLL_EVERY_MS), true);
  });
  it("build ids", () => {
    assert.equal(isNewBuild("abc", "abc"), false);
    assert.equal(isNewBuild("def", "abc"), true);
    assert.equal(isNewBuild(undefined, "abc"), false);
    assert.equal(isNewBuild("", "abc"), false);
  });
  it("one ChunkLoadError reload per minute", () => {
    assert.equal(chunkReloadAllowed(null, 0), true);
    assert.equal(chunkReloadAllowed("1000", 1000 + CHUNK_RELOAD_GUARD_MS - 1), false);
    assert.equal(chunkReloadAllowed("1000", 1000 + CHUNK_RELOAD_GUARD_MS), true);
    assert.equal(chunkReloadAllowed("garbage", 5), true);
  });
  it("waited buckets", () => {
    assert.equal(waitedBucket(null), "lt_10s");
    assert.equal(waitedBucket(30_000), "lt_1m");
    assert.equal(waitedBucket(120_000), "lt_10m");
    assert.equal(waitedBucket(4_000_000), "gte_1h");
  });
});

describe("pwa_update_shown once per session per waiting update (fix-r29)", () => {
  it("regression: pwa-update-shown-every-load: the same build reports once; a new build may report again", async () => {
    const { shownMarker, updateShownAllowed } = await import("./update-machine");
    assert.equal(updateShownAllowed(null, "abc1234"), true);
    assert.equal(updateShownAllowed(shownMarker("abc1234"), "abc1234"), false);
    assert.equal(updateShownAllowed(shownMarker("abc1234"), "def5678"), true);
    assert.equal(updateShownAllowed(shownMarker(undefined), undefined), false);
  });
});
