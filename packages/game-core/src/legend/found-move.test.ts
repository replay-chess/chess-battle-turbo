// foundLegendMove / teaserKey (phase-08 plan 8.5, 12.1).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { foundLegendMove, teaserKey, type FoundMoveInput } from "./found-move";

const kt: FoundMoveInput = { memberColor: "w", heroSide: "w", sideToMoveAtStart: "w", legendMoveUci: "d1d4", firstMemberMoveUci: "d1d4" };

describe("foundLegendMove", () => {
  it("the hero's first move matches → true; differs → false", () => {
    assert.equal(foundLegendMove(kt), true);
    assert.equal(foundLegendMove({ ...kt, firstMemberMoveUci: "e1e7" }), false);
  });
  it("compares the promotion letter case-insensitively", () => {
    assert.equal(foundLegendMove({ ...kt, legendMoveUci: "a7a8q", firstMemberMoveUci: "a7a8Q" }), true);
    assert.equal(foundLegendMove({ ...kt, legendMoveUci: "a7a8q", firstMemberMoveUci: "a7a8n" }), false);
  });
  it("member on the non-hero side → null; engine moved first → null; nothing stored or not moved yet → null", () => {
    assert.equal(foundLegendMove({ ...kt, memberColor: "b" }), null);
    assert.equal(foundLegendMove({ ...kt, sideToMoveAtStart: "b" }), null);
    assert.equal(foundLegendMove({ ...kt, legendMoveUci: null }), null);
    assert.equal(foundLegendMove({ ...kt, firstMemberMoveUci: null }), null);
  });
});

describe("teaserKey", () => {
  it("found · different · other_side · graded", () => {
    assert.equal(teaserKey(kt), "found");
    assert.equal(teaserKey({ ...kt, firstMemberMoveUci: "e1e7" }), "different");
    assert.equal(teaserKey({ ...kt, memberColor: "b" }), "other_side");
    assert.equal(teaserKey({ ...kt, sideToMoveAtStart: "b" }), "other_side");
    assert.equal(teaserKey({ ...kt, heroSide: null }), "other_side");
    assert.equal(teaserKey({ ...kt, legendMoveUci: null }), "graded");
  });
});
