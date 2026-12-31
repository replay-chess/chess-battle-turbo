// The activating aside's terms line (phase-04 plan 4.9). Tester F3 (975dac41): the renewal comes in as the shared
// phrase (lib/billing/copy.ts renewalPhrase), so a past period end reads "renewal being confirmed", never a date to come.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planSummaryHeading, planSummaryTerms } from "./PlanSummaryAside";

describe("planSummaryTerms", () => {
  it("lifetime, trial, an active member's renewal phrase, or a fresh paid start", () => {
    assert.equal(planSummaryTerms({ lifetime: true, isTrial: false, cadence: "monthly", chargeDateLabel: null, renewal: null }), "Paid once · no renewals");
    assert.equal(planSummaryTerms({ lifetime: false, isTrial: true, cadence: "monthly", chargeDateLabel: "6 Nov", renewal: null }), "7 days free · then monthly from 6 Nov");
    assert.equal(planSummaryTerms({ lifetime: false, isTrial: false, cadence: "monthly", chargeDateLabel: null, renewal: "renews 5 Jan" }), "Billed monthly · renews 5 Jan");
    assert.equal(planSummaryTerms({ lifetime: false, isTrial: false, cadence: "monthly", chargeDateLabel: null, renewal: "renewal being confirmed" }), "Billed monthly · renewal being confirmed");
    assert.equal(planSummaryTerms({ lifetime: false, isTrial: false, cadence: "yearly", chargeDateLabel: null, renewal: null }), "Billed yearly from today");
  });
});

// Tester F3 (6c9fb11e, account D): an abandoned yearly checkout showed "YOUR TRIAL · Coaching $50/year · 7 days free ·
// then yearly from 31 Dec". Until the provider confirms the checkout the aside names the plan picked, not a trial held.
describe("PlanSummaryAside before the checkout is confirmed (tester F3, 6c9fb11e)", () => {
  it("heading: 'Selected plan' until confirmed; 'Your trial' / 'Your membership' after", () => {
    assert.equal(planSummaryHeading({ isTrial: true, confirmed: false }), "Selected plan");
    assert.equal(planSummaryHeading({ isTrial: false, confirmed: false }), "Selected plan");
    assert.equal(planSummaryHeading({ isTrial: true, confirmed: true }), "Your trial");
    assert.equal(planSummaryHeading({ isTrial: false, confirmed: true }), "Your membership");
  });

  it("terms: the plan's terms with no charge date or 'from today' until confirmed", () => {
    assert.equal(planSummaryTerms({ lifetime: false, isTrial: true, cadence: "yearly", chargeDateLabel: "31 Dec", renewal: null, confirmed: false }), "7 days free · then yearly");
    assert.equal(planSummaryTerms({ lifetime: false, isTrial: false, cadence: "yearly", chargeDateLabel: null, renewal: null, confirmed: false }), "Billed yearly");
    assert.equal(planSummaryTerms({ lifetime: true, isTrial: false, cadence: "monthly", chargeDateLabel: null, renewal: null, confirmed: false }), "Paid once · no renewals");
  });
});
