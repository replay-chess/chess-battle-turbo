// features/play/hub/live-check.ts (fix-r3, staging 2026-12-04 N1): the hub's "game in progress" banner is checked
// against the named game; only a snapshot that says the game is still open keeps it, a finished or missing game drops
// it, and a failed read keeps it (the server still refuses the create).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "@/lib/api/errors";
import { frameGameRef, LIVE_RECHECK_MS, liveGameState } from "./live-check";

describe("liveGameState", () => {
  it("open while IN_PROGRESS or WAITING_FOR_OPPONENT; ended for every finished status", async () => {
    for (const status of ["IN_PROGRESS", "WAITING_FOR_OPPONENT"]) assert.equal(await liveGameState("g", async () => ({ status })), "open");
    for (const status of ["COMPLETED", "ABORTED", "CANCELLED", "EXPIRED"]) assert.equal(await liveGameState("g", async () => ({ status })), "ended");
  });

  it("a 404 / 403 is ended; a network error or a 5xx is unknown (the banner stays)", async () => {
    const fail = (e: unknown) => async () => {
      throw e;
    };
    assert.equal(await liveGameState("g", fail(new ApiError({ status: 404, code: "not_found" }))), "ended");
    assert.equal(await liveGameState("g", fail(new ApiError({ status: 403, code: "forbidden" }))), "ended");
    assert.equal(await liveGameState("g", fail(new ApiError({ status: 0, code: "network" }))), "unknown");
    assert.equal(await liveGameState("g", fail(new ApiError({ status: 503, code: "unavailable" }))), "unknown");
    assert.equal(await liveGameState("g", async () => null), "unknown");
  });
});

describe("the live signals (fix-r3 follow-up)", () => {
  it("frameGameRef reads a user-room frame's game ref and nothing else", () => {
    assert.equal(frameGameRef({ v: 1, gameRef: "cmx8rukrowb2kxr0xbm98mbhb", useq: 4 }), "cmx8rukrowb2kxr0xbm98mbhb");
    assert.equal(frameGameRef({ gameRef: "not a ref" }), null);
    assert.equal(frameGameRef(null), null);
    assert.equal(frameGameRef("cmx8rukrowb2kxr0xbm98mbhb"), null);
  });

  it("a missed frame heals within the slow re-check", () => {
    assert.ok(LIVE_RECHECK_MS <= 15_000);
  });
});
