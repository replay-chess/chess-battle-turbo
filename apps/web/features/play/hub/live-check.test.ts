// features/play/hub/live-check.ts (fix-r3, staging 2026-12-04 N1): the hub's "game in progress" banner is checked
// against the named game; only a snapshot that says the game is still open keeps it, a finished or missing game drops
// it, and a failed read keeps it (the server still refuses the create).
import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { ApiError } from "@/lib/api/errors";
import { frameGameRef, LIVE_RECHECK_MS, liveGameState, matchedBanner, startedGameBanner } from "./live-check";
import { liveGameText } from "./hub-copy";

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

// fix-r5 F7 (staging 2026-12-16 N3): a game that started elsewhere (accepted in another tab, a rematch) reaches the hub
// as `games:changed {gameRef}`; only an open human game the viewer plays becomes the banner.
describe("startedGameBanner", () => {
  const REF = "cmxp9vi79uoq2d3ao06nymbut";
  const snap = (over: Record<string, unknown> = {}) => async () => ({
    status: "IN_PROGRESS",
    mode: "FRIEND",
    you: { role: "player", color: "b" as const },
    players: { w: { displayName: "TestPool23 E2E" }, b: { displayName: "TestPool22 E2E" } },
    ...over,
  });
  it("an open human game the viewer plays: the banner with the opponent's name", async () => {
    assert.deepEqual(await startedGameBanner(REF, snap()), { ref: REF, opponentName: "TestPool23 E2E" });
    assert.deepEqual(await startedGameBanner(REF, snap({ mode: "ONLINE", status: "WAITING_FOR_OPPONENT", players: {} })), { ref: REF, opponentName: null });
  });
  it("an ended game, an engine game, a spectated one, or a failed read: nothing", async () => {
    assert.equal(await startedGameBanner(REF, snap({ status: "COMPLETED" })), null);
    assert.equal(await startedGameBanner(REF, snap({ mode: "BOT" })), null);
    assert.equal(await startedGameBanner(REF, snap({ mode: "LEGEND_BOT" })), null);
    assert.equal(await startedGameBanner(REF, snap({ you: { role: "spectator", color: null } })), null);
    assert.equal(await startedGameBanner(REF, async () => Promise.reject(new Error("network"))), null);
  });
});

// fix-r6 (staging A7): a queue match's banner names the opponent from the frame.
test("matchedBanner: the queue:matched frame's opponent names the banner", () => {
  const ref = "cmxpxxfiaq8692gsq0i007jss";
  assert.deepEqual(matchedBanner({ gameRef: ref, opponent: { displayName: " TestPool22 E2E " } }), { ref, opponentName: "TestPool22 E2E" });
  assert.deepEqual(matchedBanner({ gameRef: ref }), { ref, opponentName: null });
  assert.equal(matchedBanner({ gameRef: "nope" }), null);
  assert.equal(liveGameText("TestPool22 E2E"), "You have a game in progress vs TestPool22 E2E.");
});
