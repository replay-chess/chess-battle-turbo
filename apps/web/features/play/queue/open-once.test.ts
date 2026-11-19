import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { claimGameOpen, type OpenSlot } from "./open-once";

describe("claimGameOpen", () => {
  it("regression: queue-duplicate-game-navigation: a game is opened once, however often the effect re-runs", () => {
    const slot: OpenSlot = { current: null };
    const opened: string[] = [];
    const open = (ref: string) => {
      if (claimGameOpen(slot, ref)) opened.push(`/game/${ref}`);
    };
    // The timer fires, then a re-render (rating refetch, a new match object for the same ref) schedules it again,
    // and the player also presses Go to the Board while the route compiles.
    open("cm3p9game000000000000001");
    open("cm3p9game000000000000001");
    open("cm3p9game000000000000001");
    assert.deepEqual(opened, ["/game/cm3p9game000000000000001"]);
  });

  it("a later match (a new search from the same screen) opens its own game", () => {
    const slot: OpenSlot = { current: null };
    assert.equal(claimGameOpen(slot, "cm3p9game000000000000001"), true);
    assert.equal(claimGameOpen(slot, "cm3p9game000000000000002"), true);
    assert.equal(claimGameOpen(slot, "cm3p9game000000000000002"), false);
  });
});
