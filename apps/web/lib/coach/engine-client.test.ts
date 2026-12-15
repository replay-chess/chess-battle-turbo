// The coach's engine budget (2026-12 dev browser pass: a legal typed what-if got "engine unavailable" because the fixed
// 2.5 s budget does not cover a US East → Mumbai call to a busy 1-CPU worker): the timeout and the what-if node
// budget come from env, with safe defaults and clamping.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ENGINE_NODES_MAX, ENGINE_NODES_MIN } from "@repo/contracts/internal/engine";
import { COACH_ENGINE_TIMEOUT_DEFAULT_MS, COACH_WHATIF_NODES_DEFAULT, engineTimeoutMs, whatIfNodes } from "./engine-client";

describe("engine budget from env", () => {
  it("defaults: 5 s for the call, 100k nodes for a what-if", () => {
    assert.equal(engineTimeoutMs({}), COACH_ENGINE_TIMEOUT_DEFAULT_MS);
    assert.equal(COACH_ENGINE_TIMEOUT_DEFAULT_MS, 5_000);
    assert.equal(whatIfNodes({}), COACH_WHATIF_NODES_DEFAULT);
    assert.equal(COACH_WHATIF_NODES_DEFAULT, 100_000);
  });
  it("reads and clamps the values; a bad one is the default", () => {
    assert.equal(engineTimeoutMs({ COACH_ENGINE_TIMEOUT_MS: "7000" }), 7_000);
    assert.equal(engineTimeoutMs({ COACH_ENGINE_TIMEOUT_MS: "100" }), 1_000);
    assert.equal(engineTimeoutMs({ COACH_ENGINE_TIMEOUT_MS: "99999" }), 15_000);
    assert.equal(engineTimeoutMs({ COACH_ENGINE_TIMEOUT_MS: "soon" }), 5_000);
    assert.equal(whatIfNodes({ COACH_WHATIF_NODES: "1" }), ENGINE_NODES_MIN);
    assert.equal(whatIfNodes({ COACH_WHATIF_NODES: "9999999" }), ENGINE_NODES_MAX);
    assert.equal(whatIfNodes({ COACH_WHATIF_NODES: "150000" }), 150_000);
  });
});
