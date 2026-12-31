// The arena's Sentry spans and their sampling rates (phase-12 plan §10.2): scheduler fires and mirror loads at 1.0,
// pairing batches at 0.1, every other span left to the default; without a DSN a span runs its callback and returns its
// value (sync and async), so the modules behave the same in tests.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tournamentSpan, tournamentTraceRate } from "../../src/tournaments/spans";

describe("tournament spans", () => {
  it("rates by span name", () => {
    assert.equal(tournamentTraceRate("tournament.scheduler.fire"), 1);
    assert.equal(tournamentTraceRate("tournament.mirror.load"), 1);
    assert.equal(tournamentTraceRate("tournament.pair_batch"), 0.1);
    assert.equal(tournamentTraceRate("websocket.join_game"), null);
    assert.equal(tournamentTraceRate(undefined), null);
  });

  it("runs the callback and hands back its value", async () => {
    assert.equal(tournamentSpan("tournament.scheduler.fire", { kind: "start", slug: "a" }, () => 7), 7);
    assert.equal(await tournamentSpan("tournament.mirror.load", { reason: "load" }, async () => "rows"), "rows");
    await assert.rejects(tournamentSpan("tournament.pair_batch", { slug: "a", pairs: 1, attempt: 0 }, async () => {
      throw new Error("transport");
    }), /transport/);
  });
});
