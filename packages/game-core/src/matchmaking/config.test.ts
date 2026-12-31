// Matchmaking constants (phase-09 plan 8.2.1).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { QUEUE_CONFIG_FAST, QUEUE_CONFIG_REAL, queueConfigFor, withoutMerging } from "./config";

describe("queue config", () => {
  it("real: ±100, +100 at 20 s and every 10 s, any rating at 60 s, merge at 20 s, time out at 120 s, 3 s countdown, 15 s join window", () => {
    const c = queueConfigFor("real");
    assert.equal(c, QUEUE_CONFIG_REAL);
    assert.deepEqual(
      [c.RANGE_TIGHT, c.WIDEN_AT_MS, c.RANGE_STEP, c.RANGE_STEP_MS, c.RANGE_ANY_AT_MS, c.MERGE_PRESETS_AT_MS, c.TIMEOUT_MS, c.TICK_MS],
      [100, 20_000, 100, 10_000, 60_000, 20_000, 120_000, 1_000],
    );
    // A reconnect may resume a search for as long as it can still be running (the timeout + 10 s).
    assert.equal(c.SINCE_MAX_AGE_MS, c.TIMEOUT_MS + 10_000);
    assert.deepEqual(
      [c.DISCONNECT_GRACE_MS, c.RECENT_OPPONENT_MS, c.MATCH_COUNTDOWN_MS, c.ONLINE_JOIN_WINDOW_MS, c.CREATE_RETRIES],
      [3_000, 60_000, 3_000, 15_000, 3],
    );
    assert.deepEqual(c.JOIN_RATE, { count: 1, windowMs: 2_000 });
    assert.deepEqual(c.ABORT_LIMIT, { count: 3, windowMs: 600_000, cooldownMs: 300_000 });
  });

  it("fast: the test profile scales the waits and keeps the ranges and limits", () => {
    const f = queueConfigFor("fast");
    assert.equal(f, QUEUE_CONFIG_FAST);
    assert.deepEqual(
      [f.WIDEN_AT_MS, f.RANGE_STEP_MS, f.RANGE_ANY_AT_MS, f.MERGE_PRESETS_AT_MS, f.TIMEOUT_MS, f.TICK_MS, f.DISCONNECT_GRACE_MS, f.RECENT_OPPONENT_MS],
      [2_000, 1_000, 6_000, 2_000, 12_000, 250, 1_000, 6_000],
    );
    // The same schedule at a tenth of the time.
    for (const k of ["WIDEN_AT_MS", "RANGE_STEP_MS", "RANGE_ANY_AT_MS", "TIMEOUT_MS"] as const) assert.equal(f[k] * 10, QUEUE_CONFIG_REAL[k], k);
    assert.ok(f.SINCE_MAX_AGE_MS >= f.TIMEOUT_MS);
    assert.deepEqual([f.MATCH_COUNTDOWN_MS, f.ONLINE_JOIN_WINDOW_MS], [1_000, 3_000]);
    assert.deepEqual([f.RANGE_TIGHT, f.RANGE_STEP, f.CREATE_RETRIES], [100, 100, 3]);
    assert.deepEqual(f.JOIN_RATE, QUEUE_CONFIG_REAL.JOIN_RATE);
    assert.deepEqual(f.ABORT_LIMIT, QUEUE_CONFIG_REAL.ABORT_LIMIT);
  });

  it("merging can be switched off; the configs are frozen", () => {
    assert.equal(withoutMerging(QUEUE_CONFIG_REAL).MERGE_PRESETS_AT_MS, null);
    assert.ok(Object.isFrozen(QUEUE_CONFIG_REAL) && Object.isFrozen(QUEUE_CONFIG_FAST));
  });
});
