import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FORCED_FINALIZE_SKEW_MS, forcedFinalizeDue } from "./lifecycle";
import { forcedFinalizeAt } from "./limits";

// The forced finalize (plan §8.7 trigger (c)) is decided by the row's own times: a socket that armed its timer from a
// stale schedule (an old cached INT-9 at boot) must not close a live arena early with its games unscored
// (INTEGRATE-FULL, regression: stale-schedule-forced-finalize).
describe("forcedFinalizeDue", () => {
  const endsAt = new Date("2026-12-04T03:00:00.000Z");
  const blitz = { endsAt, initialSeconds: 300, incrementSeconds: 3 };
  const due = forcedFinalizeAt(endsAt, blitz).getTime();

  it("refuses before endsAt + maxGameSec (minus the skew), and before endsAt", () => {
    assert.equal(forcedFinalizeDue(blitz, new Date(endsAt.getTime() - 19 * 60_000)), false, "19 min before the end (the observed stale boot)");
    assert.equal(forcedFinalizeDue(blitz, endsAt), false, "at endsAt: games still run");
    assert.equal(forcedFinalizeDue(blitz, new Date(due - FORCED_FINALIZE_SKEW_MS - 1)), false);
  });

  it("allows it from endsAt + maxGameSec − skew on (the socket's timer, the daily backstop)", () => {
    assert.equal(forcedFinalizeDue(blitz, new Date(due - FORCED_FINALIZE_SKEW_MS)), true);
    assert.equal(forcedFinalizeDue(blitz, new Date(due)), true);
    assert.equal(forcedFinalizeDue(blitz, new Date(due + 10 * 60_000)), true);
  });

  it("an arena with no end is never force-finalized", () => {
    assert.equal(forcedFinalizeDue({ endsAt: null, initialSeconds: 300, incrementSeconds: 3 }, new Date(due + 86_400_000)), false);
  });
});
