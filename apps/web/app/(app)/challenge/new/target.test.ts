import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { challengeNewTargetOf } from "./target";

describe("/challenge/new → the hub's Friend tab (phase-09 plan §7.6)", () => {
  it("no query → /play?tab=friend", () => {
    assert.equal(challengeNewTargetOf({}), "/play?tab=friend");
  });

  it("keeps the incoming query after tab=friend (opponent with its @ encoded)", () => {
    assert.equal(challengeNewTargetOf({ opponent: "@martin_k" }), "/play?tab=friend&opponent=%40martin_k");
    assert.equal(challengeNewTargetOf({ tc: "5+3", utm: ["a", "b"] }), "/play?tab=friend&tc=5%2B3&utm=a&utm=b");
  });

  it("an incoming tab never overrides the Friend tab", () => {
    assert.equal(challengeNewTargetOf({ tab: "bot", opponent: "x_y" }), "/play?tab=friend&opponent=x_y");
  });
});
