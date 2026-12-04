import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { alreadyInGameRef } from "./already-in-game";

describe("legacy already_in_game bodies (fix-b, staging M7)", () => {
  it("reads the member's own game, a ref-less refusal, and ignores other bodies", () => {
    assert.equal(alreadyInGameRef({ error: "x", details: { reason: "already_in_game", gameRef: "cabc" } }), "cabc");
    assert.equal(alreadyInGameRef({ error: "x", details: { reason: "already_in_game" } }), null);
    assert.equal(alreadyInGameRef({ error: "x", details: { reason: "already_started" } }), undefined);
    assert.equal(alreadyInGameRef({ error: "x" }), undefined);
    assert.equal(alreadyInGameRef(null), undefined);
  });
});
