// regression: staging F3 (fix-b) — the legacy picker grouped 5 | 5 under Blitz while the game and its review said
// Rapid. Its groups now come from the shared classification (game-core timeClassOf + poolOf).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { poolOf, timeClassOf } from "@repo/game-core/rules/timeClass";
import { timeControlGroup } from "./TimeControlSelector";

describe("TimeControlSelector groups", () => {
  it("5 | 5 is Rapid, as everywhere else; the other presets keep their group", () => {
    assert.equal(timeControlGroup(300, 5), "Rapid");
    assert.equal(poolOf(timeClassOf({ initialSeconds: 300, incrementSeconds: 5 })), "Rapid", "the review's classification");
    assert.deepEqual(
      [[60, 0], [60, 1], [120, 1], [180, 0], [180, 2], [600, 0], [900, 10], [1800, 0]].map(([t, i]) => timeControlGroup(t!, i!)),
      ["Bullet", "Bullet", "Bullet", "Blitz", "Blitz", "Rapid", "Rapid", "Rapid"],
    );
  });
});
