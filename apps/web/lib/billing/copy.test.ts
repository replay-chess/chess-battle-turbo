import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COACH_LIMITS } from "./coach-limits";
import { BILLING_PROVIDER_INFO } from "./providers/info";
import {
  periodEndPassed,
  renewalLabel,
  renewalPhrase,
  renewalValue,
  LEGACY_SALES_FAQS,
  LIFETIME_COPY,
  MONEY_BACK_COPY,
  MONEY_BACK_DAYS,
  PLAN_FEATURES,
  PLAN_FEATURE_ROWS,
  PRICES_TAX_LINE,
  SALES_FAQS,
  SUBSCRIBER_FAQS,
  fairUseSummary,
  formatBillingDate,
  planPriceNote,
  YEARLY_SAVING_LABEL,
} from "./copy";

describe("billing copy", () => {
  it("formats billing dates as short US dates", () => {
    assert.equal(formatBillingDate("2026-09-10T12:00:00.000Z"), "Sep 10, 2026");
    assert.equal(formatBillingDate("not-a-date"), "—");
  });

  it("keeps the pre-v3 feature list and FAQ sets the legacy pages read (NEXT_PUBLIC_PUBLIC_V3 off)", () => {
    assert.equal(PLAN_FEATURES.length, 5);
    assert.ok(LEGACY_SALES_FAQS.length >= 5);
    assert.ok(SUBSCRIBER_FAQS.length >= 5);
    for (const faq of [...LEGACY_SALES_FAQS, ...SUBSCRIBER_FAQS]) {
      assert.ok(faq.question.length > 0);
      assert.ok(faq.answer.length > 0);
    }
    assert.match(LEGACY_SALES_FAQS[0]!.answer, /\$5 per month, or \$50 per year.*saves 17%.*\$200 once/);
    assert.equal(MONEY_BACK_COPY, "15-day money-back guarantee. Cancel anytime.");
    for (const faq of [...LEGACY_SALES_FAQS, ...SUBSCRIBER_FAQS]) assert.doesNotMatch(faq.answer, /30-day/, faq.question);
  });
});

describe("v3 pricing copy (phase-11 plan S2, D22; interface check R0.7, R0.12)", () => {
  it("SALES_FAQS: the four design questions with stable ids, the 15-day guarantee, prices from the catalog", () => {
    assert.deepEqual(
      SALES_FAQS.map((f) => [f.id, f.question]),
      [
        ["cancel", "Can I cancel any time?"],
        ["trial", "Is there a free trial?"],
        ["payment", "Who handles payment?"],
        ["switch", "Switching monthly ↔ yearly?"],
      ],
    );
    assert.equal(MONEY_BACK_DAYS, 15);
    assert.match(SALES_FAQS[0]!.answer, /15-day money-back guarantee: a full refund within 15 days of your first payment, once per person/);
    assert.match(SALES_FAQS[1]!.answer, /7 days, once per person.*day 8 \(\$5 a month or \$50 a year\)/);
    assert.match(SALES_FAQS[3]!.answer, /Lifetime \(\$200 once\)/);
    const all = SALES_FAQS.map((f) => f.question + " " + f.answer).join("\n");
    assert.doesNotMatch(all, /30-day|Stripe/, "no old guarantee");
    // The merchant of record is named only through BILLING_PROVIDER_INFO, in the payment answer, with the tax line.
    assert.ok(SALES_FAQS[2]!.answer.includes(`${BILLING_PROVIDER_INFO.displayName}, our merchant of record`), SALES_FAQS[2]!.answer);
    assert.ok(SALES_FAQS[2]!.answer.includes(PRICES_TAX_LINE));
    for (const f of SALES_FAQS.filter((x) => x.id !== "payment")) assert.ok(!f.answer.includes(BILLING_PROVIDER_INFO.displayName), f.id);
  });

  it("PLAN_FEATURE_ROWS: seven rows; the coach row is fair use, never unlimited, and links to /help#fair-use", () => {
    assert.equal(PLAN_FEATURE_ROWS.length, 7);
    assert.equal(new Set(PLAN_FEATURE_ROWS.map((r) => r.id)).size, 7);
    const coach = PLAN_FEATURE_ROWS.find((r) => r.id === "coach")!;
    assert.equal(coach.detail, "About any move, fair use applies");
    assert.deepEqual(coach.link, { text: "fair use", href: "/help#fair-use" });
    assert.ok(coach.detail.includes(coach.link!.text) && coach.shortDetail.includes(coach.link!.text));
    for (const r of PLAN_FEATURE_ROWS) assert.doesNotMatch(`${r.detail} ${r.shortDetail}`, /unlimited/i, r.id);
  });

  it("fair-use numbers come from COACH_LIMITS, never hard-coded", () => {
    assert.equal(
      fairUseSummary(),
      `Members can ask up to ${COACH_LIMITS.member.perDay} questions a day and ${COACH_LIMITS.member.perMonth} a month; during the free trial, ${COACH_LIMITS.trial.perDay} a day and ${COACH_LIMITS.trial.perTrial} in total.`,
    );
    const changed = { ...COACH_LIMITS, member: { ...COACH_LIMITS.member, perDay: 99 } };
    assert.match(fairUseSummary(changed), /up to 99 questions a day/);
  });

  it("price notes per interval", () => {
    assert.equal(planPriceNote("monthly"), "Billed monthly. Cancel any time.");
    assert.equal(planPriceNote("yearly"), "About $4.17 a month, billed yearly. Save 17%.");
    assert.equal(YEARLY_SAVING_LABEL, "−17%");
  });

  it("tax line and the lifetime offer (owner: $200 once, no trial, 15-day guarantee)", () => {
    assert.equal(PRICES_TAX_LINE, BILLING_PROVIDER_INFO.pricesIncludeTax ? "Prices in USD, tax included." : "Prices in USD, plus tax where applicable.");
    assert.equal(LIFETIME_COPY.price, "$200");
    assert.equal(LIFETIME_COPY.pitch, "Pay once. Yours for life. No renewals.");
    assert.equal(LIFETIME_COPY.cta, "Get lifetime · $200");
    assert.equal(LIFETIME_COPY.owned, "You have lifetime access");
    assert.equal(LIFETIME_COPY.switchNote, "Your subscription ends when you switch; unused days of your last payment are refunded.");
    assert.equal(LIFETIME_COPY.noTrial, "No free trial; the 15-day money-back guarantee applies.");
  });
});

describe("trial copy", () => {
  it("states the price and the cancel-by date under the trial button", async () => {
    const { trialTermsLine, trialChargeDate } = await import("./copy");
    const charge = trialChargeDate(new Date("2026-11-01T10:00:00Z"));
    assert.equal(charge.toISOString(), "2026-11-08T10:00:00.000Z");
    assert.equal(trialTermsLine("month", charge), "Then $5/month. Cancel before 8 Nov and you won't be charged.");
    assert.equal(trialTermsLine("year", charge), "Then $50/year. Cancel before 8 Nov and you won't be charged.");
  });

  it("the trial terms are hydration-safe: the server snapshot is date-free, the client's is the viewer's day", async () => {
    const { trialTermsLine, trialChargeLabelSnapshot } = await import("./copy");
    // Regression (INTEGRATE-2): the server (IST, past midnight) and the browser (UTC) printed different days.
    const snap = trialChargeLabelSnapshot(() => new Date("2026-11-13T19:00:00Z"));
    assert.equal(snap.server(), null);
    assert.equal(trialTermsLine("year", snap.server()), "Then $50/year. Cancel before your trial ends and you won't be charged.");
    assert.match(trialTermsLine("year", snap.client()), /^Then \$50\/year\. Cancel before (20|21) Nov and you won't be charged\.$/);
    // Stable by value between calls (useSyncExternalStore compares snapshots).
    assert.equal(snap.client(), snap.client());
  });

  it("says there is a trial and no free version", () => {
    const qs = LEGACY_SALES_FAQS.map((f) => f.question + " " + f.answer).join("\n");
    assert.match(qs, /7 days are free/);
    assert.match(qs, /no free version|Is there a free version\?/i);
    assert.doesNotMatch(qs, /do not require an account|Try page/);
  });
});

describe("trialMembershipCopy", () => {
  it("is null outside a trial", async () => {
    const { trialMembershipCopy } = await import("./copy");
    assert.equal(trialMembershipCopy({ trial: { active: false, endsAt: null, daysLeft: 0 } }), null);
    assert.equal(trialMembershipCopy({}), null);
  });

  it("shows days left and the first charge during the trial", async () => {
    const { trialMembershipCopy } = await import("./copy");
    const copy = trialMembershipCopy({
      trial: { active: true, endsAt: "2026-11-08T17:00:00Z", daysLeft: 5 },
      interval: "month",
      priceCents: 500,
    });
    assert.deepEqual(copy, {
      badge: "Trial · 5 days left",
      dateLabel: "First charge",
      dateValue: "8 Nov",
      note: "Your 7-day free trial is on. First charge $5/month on 8 Nov. Cancel before then and you won't be charged.",
    });
  });

  it("says 1 day, singular", async () => {
    const { trialMembershipCopy } = await import("./copy");
    assert.equal(
      trialMembershipCopy({ trial: { active: true, endsAt: "2026-11-08T17:00:00Z", daysLeft: 1 } })?.badge,
      "Trial · 1 day left",
    );
  });

  it("promises no charge when the trial was cancelled", async () => {
    const { trialMembershipCopy } = await import("./copy");
    const copy = trialMembershipCopy({
      trial: { active: true, endsAt: "2026-11-08T17:00:00Z", daysLeft: 3 },
      cancelAtPeriodEnd: true,
    });
    assert.equal(copy?.note, "Your trial ends on 8 Nov. You won't be charged.");
    assert.equal(copy?.dateLabel, "Trial ends");
  });
});

// fix-r7 / fix-r8 / fix-r9 (staging run 9, 59201199, c2ef30cd): a past period end is never a renewal to come nor a field: "Renewal · Being confirmed", never a
// renewal to come ("Renews on", or fix-r7's "Renewal due", which read as an upcoming due date).
describe("renewalLabel", () => {
  it("a future period end renews; a past one is due; none or a bad date renews", () => {
    const now = Date.parse("2026-12-17T10:00:00.000Z");
    assert.equal(renewalLabel("2027-01-22T00:00:00.000Z", now), "Renews on");
    assert.equal(renewalLabel("2026-11-22T00:00:00.000Z", now), "Renewal");
    assert.equal(renewalValue("2026-11-22T00:00:00.000Z", () => "Nov 22, 2026", now), "Being confirmed", "never a past date as a field");
    assert.equal(renewalValue("2027-01-22T00:00:00.000Z", () => "Jan 22, 2027", now), "Jan 22, 2027");
    assert.equal(periodEndPassed("2026-11-22T00:00:00.000Z", now), true);
    assert.equal(periodEndPassed("2027-01-22T00:00:00.000Z", now), false);
    assert.equal(periodEndPassed(null, now), false);
    assert.equal(renewalLabel(null, now), "Renews on");
    assert.equal(renewalLabel("not a date", now), "Renews on");
  });
});

// Tester F3 (975dac41): the pricing "Your plan" line and the activating aside said "renews 22 Nov" on 24 Dec. The short
// phrase follows the profile's rule: a past period end is "renewal being confirmed" (cancelling: "ending now").
describe("renewalPhrase", () => {
  const now = Date.parse("2026-12-24T10:00:00.000Z");
  const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  it("a future end renews (or ends) on its date; a past one is never shown as to come", () => {
    assert.equal(renewalPhrase("2027-01-22T00:00:00.000Z", false, fmt, now), "renews 22 Jan");
    assert.equal(renewalPhrase("2027-01-22T00:00:00.000Z", true, fmt, now), "ends 22 Jan");
    assert.equal(renewalPhrase("2026-11-22T00:00:00.000Z", false, fmt, now), "renewal being confirmed");
    assert.equal(renewalPhrase("2026-12-17T00:00:00.000Z", false, fmt, now), "renewal being confirmed");
    assert.equal(renewalPhrase("2026-11-22T00:00:00.000Z", true, fmt, now), "ending now");
  });
  it("no end, or one the formatter cannot read → nothing", () => {
    assert.equal(renewalPhrase(null, false, fmt, now), null);
    assert.equal(renewalPhrase("2027-01-22T00:00:00.000Z", false, () => null, now), null);
  });
});
