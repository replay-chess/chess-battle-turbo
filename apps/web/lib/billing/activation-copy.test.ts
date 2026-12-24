// Phase-04 plan 4.6, 4.9: the copy helpers of the activating pages and TrialTermsLine.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ACTIVATION_FEATURES, activationRenewal, destinationLabel, priceLabel, shortDateLabel, trialChargeDateFrom, trialTermsText, waitedLabel } from "./activation-copy";
import { PLAN_FEATURES, trialChargeDate } from "./copy";

describe("activation copy", () => {
  it("shortDateLabel formats d MMM in the viewer's zone, UTC for an unknown zone", () => {
    assert.equal(shortDateLabel("2026-11-05T22:30:00.000Z", "UTC"), "5 Nov");
    assert.equal(shortDateLabel("2026-11-05T22:30:00.000Z", "Asia/Kolkata"), "6 Nov");
    assert.equal(shortDateLabel("2026-11-05T22:30:00.000Z", "Not/AZone"), "5 Nov");
    assert.equal(shortDateLabel(null), null);
    assert.equal(shortDateLabel("nope"), null);
  });

  it("priceLabel uses the catalogue unless the member's own price is given", () => {
    assert.deepEqual(priceLabel("month"), { price: "$5", per: "month" });
    assert.deepEqual(priceLabel("year"), { price: "$50", per: "year" });
    assert.deepEqual(priceLabel("month", 499), { price: "$4.99", per: "month" });
  });

  it("trialTermsText: the trial, trial-used and lifetime variants of plan 4.6", () => {
    assert.equal(trialTermsText({ trial: true, interval: "month", chargeDateLabel: "6 Nov" }), "Then $5/month. Cancel before 6 Nov and you won't be charged.");
    assert.equal(trialTermsText({ trial: false, interval: "month", chargeDateLabel: null }), "Billed $5 today, then monthly. Cancel any time.");
    assert.equal(trialTermsText({ trial: false, interval: "year", chargeDateLabel: "6 Nov" }), "Billed $50 today, then yearly. Cancel any time.");
    assert.equal(trialTermsText({ trial: false, interval: null, chargeDateLabel: null }), "Billed $200 once today. No renewals.");
    assert.equal(trialTermsText({ trial: true, interval: null, chargeDateLabel: "6 Nov" }), "Billed $200 once today. No renewals.", "lifetime never has a trial");
  });

  it("waitedLabel rounds to seconds, then minutes", () => {
    assert.equal(waitedLabel(44_600), "45 s");
    assert.equal(waitedLabel(120_000), "2 min");
    assert.equal(waitedLabel(-5), "0 s");
    assert.equal(waitedLabel(3 * 3_600_000 + 5 * 60_000), "3 h 5 min");
  });

  it("destinationLabel names the section at a segment boundary; /games by default", () => {
    assert.equal(destinationLabel("/play?tc=blitz"), "Play");
    assert.equal(destinationLabel("/review/cabc"), "Your review");
    assert.equal(destinationLabel("/tournaments"), "Tournaments");
    assert.equal(destinationLabel("/tournament/x"), "Tournament");
    assert.equal(destinationLabel("/t/friday-opera-arena-txc/join?c=V8MY9HCV&autojoin=1"), "Tournament", "the P12 invite");
    assert.equal(destinationLabel("/tx"), "My games");
    assert.equal(destinationLabel("/playground"), "My games");
    assert.equal(destinationLabel(null), "My games");
  });
});

describe("activation copy stays in step with copy.ts", () => {
  it("the aside rows are PLAN_FEATURES without the Weakness Profile; the charge date is day 8", () => {
    assert.deepEqual(ACTIVATION_FEATURES, PLAN_FEATURES.filter((f) => f !== "Your Weakness Profile"));
    const now = new Date("2026-11-05T12:00:00Z");
    assert.equal(trialChargeDateFrom(now).toISOString(), trialChargeDate(now).toISOString());
  });
});

// Tester F3 (975dac41): /checkout/activating said "Billed monthly · renews 22 Nov" on 24 Dec.
describe("activationRenewal (the activating aside's renewal phrase)", () => {
  const now = Date.parse("2026-12-24T10:00:00.000Z");
  const e = { entitled: true, currentPeriodEnd: "2027-01-22T00:00:00.000Z", cancelAtPeriodEnd: false };
  it("an active paid member: the date while ahead; past → being confirmed; cancelling → ends / ending now", () => {
    assert.equal(activationRenewal(e, { trial: false, lifetime: false, timeZone: "UTC", now }), "renews 22 Jan");
    assert.equal(activationRenewal({ ...e, currentPeriodEnd: "2026-11-22T00:00:00.000Z" }, { trial: false, lifetime: false, timeZone: "UTC", now }), "renewal being confirmed");
    assert.equal(activationRenewal({ ...e, cancelAtPeriodEnd: true }, { trial: false, lifetime: false, timeZone: "UTC", now }), "ends 22 Jan");
    assert.equal(activationRenewal({ ...e, currentPeriodEnd: "2026-11-22T00:00:00.000Z", cancelAtPeriodEnd: true }, { trial: false, lifetime: false, timeZone: "UTC", now }), "ending now");
  });
  it("nothing for a trial, the lifetime purchase, or a viewer who is not entitled", () => {
    assert.equal(activationRenewal(e, { trial: true, lifetime: false, timeZone: "UTC", now }), null);
    assert.equal(activationRenewal(e, { trial: false, lifetime: true, timeZone: "UTC", now }), null);
    assert.equal(activationRenewal({ ...e, entitled: false }, { trial: false, lifetime: false, timeZone: "UTC", now }), null);
  });
});
