// The activating aside's terms line (phase-04 plan 4.9). Tester F3 (975dac41): the renewal comes in as the shared
// phrase (lib/billing/copy.ts renewalPhrase), so a past period end reads "renewal being confirmed", never a date to come.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planSummaryTerms } from "./PlanSummaryAside";

describe("planSummaryTerms", () => {
  it("lifetime, trial, an active member's renewal phrase, or a fresh paid start", () => {
    assert.equal(planSummaryTerms({ lifetime: true, isTrial: false, cadence: "monthly", chargeDateLabel: null, renewal: null }), "Paid once · no renewals");
    assert.equal(planSummaryTerms({ lifetime: false, isTrial: true, cadence: "monthly", chargeDateLabel: "6 Nov", renewal: null }), "7 days free · then monthly from 6 Nov");
    assert.equal(planSummaryTerms({ lifetime: false, isTrial: false, cadence: "monthly", chargeDateLabel: null, renewal: "renews 5 Jan" }), "Billed monthly · renews 5 Jan");
    assert.equal(planSummaryTerms({ lifetime: false, isTrial: false, cadence: "monthly", chargeDateLabel: null, renewal: "renewal being confirmed" }), "Billed monthly · renewal being confirmed");
    assert.equal(planSummaryTerms({ lifetime: false, isTrial: false, cadence: "yearly", chargeDateLabel: null, renewal: null }), "Billed yearly from today");
  });
});
