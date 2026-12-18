// The required banner's lead follows where the visitor came from (verify-1 UI finding 15).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { requiredLead } from "./PricingBanner";

describe("pricing required banner lead", () => {
  it("tournament pages: tournaments need a membership; everything else: coaching", () => {
    assert.equal(requiredLead("Tournament"), "Tournaments need a membership.");
    assert.equal(requiredLead("Tournaments"), "Tournaments need a membership.");
    assert.equal(requiredLead("Play"), "Coaching needs a membership.");
    assert.equal(requiredLead(null), "Coaching needs a membership.");
  });
});
