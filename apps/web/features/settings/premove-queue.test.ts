import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addPremove, nextQueued, premoveLimit, virtualFen } from "./premove-queue";

const m = (from: string, to: string) => ({ from, to, uci: from + to });

describe("premove queue (Settings › Board › Premoves)", () => {
  it("limits: off 0, one 1, up to 3 → 3", () => {
    assert.equal(premoveLimit("off"), 0);
    assert.equal(premoveLimit("one"), 1);
    assert.equal(premoveLimit("three"), 3);
  });

  it("one: a new premove replaces the reducer's; three: queues up to two more", () => {
    assert.deepEqual(addPremove([], m("e2", "e4"), true, 1), {
      queue: [],
      toReducer: true,
    });
    let q = addPremove([], m("d2", "d4"), true, 3);
    assert.deepEqual(q, { queue: [m("d2", "d4")], toReducer: false });
    q = addPremove(q.queue, m("g1", "f3"), true, 3);
    assert.equal(q.queue.length, 2);
    q = addPremove(q.queue, m("b1", "c3"), true, 3);
    assert.equal(q.queue.length, 2, "a fourth premove is ignored");
    assert.deepEqual(addPremove([m("a2", "a3")], m("e2", "e4"), false, 3), {
      queue: [],
      toReducer: true,
    });
  });

  it("next: a valid head goes to the reducer; an invalid one drops the queue", () => {
    assert.deepEqual(
      nextQueued([m("d2", "d4"), m("g1", "f3")], () => true),
      { send: m("d2", "d4"), queue: [m("g1", "f3")] },
    );
    assert.deepEqual(
      nextQueued([m("d2", "d4"), m("g1", "f3")], () => false),
      { send: null, queue: [] },
    );
    assert.deepEqual(
      nextQueued([], () => true),
      { send: null, queue: [] },
    );
  });

  it("virtualFen moves the pieces of the queued premoves (side to move unchanged)", () => {
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";
    assert.equal(virtualFen(start, [m("e2", "e4"), m("g1", "f3")]), "rnbqkbnr/pppppppp/8/8/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 0 1");
    assert.equal(virtualFen(start, []), start);
  });
});
