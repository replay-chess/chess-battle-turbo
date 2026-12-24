// Plan step copy and state mapping (phase-04 plan §4.6).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shortDateLabel, trialChargeDateFrom, trialTermsText } from "@/lib/billing/activation-copy";
import { PLAN_FEATURE_ROWS } from "@/lib/billing/copy";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import {
  CHECKOUT_HINT,
  CTA_LOADING,
  checkoutErrorView,
  planBanner,
  planCard,
  planCopy,
  PLAN_STEP_FEATURES,
  planChoiceParam,
  planChoices,
  planParam,
  planStepViews,
  planTermsText,
  planTimeline,
  trialOffered,
  providersLabel,
  yearlyDiscountLabel,
} from "./plan-view";

describe("planParam", () => {
  it("defaults to monthly (the board's default, inv-pub Q5)", () => {
    assert.equal(planParam(undefined), "monthly");
    assert.equal(planParam(null), "monthly");
    assert.equal(planParam("weekly"), "monthly");
    assert.equal(planParam("monthly"), "monthly");
    assert.equal(planParam("yearly"), "yearly");
  });
});

describe("planCopy", () => {
  it("trial eligible: the board", () => {
    assert.deepEqual(planCopy(true), {
      h1: "Start your 7-day free trial.",
      lead: "Pick how you'll be billed after the trial. A card is needed now; nothing is charged today, and your games start importing as soon as the trial begins.",
      leadShort: "A card is needed now; nothing is charged today. One free trial per person.",
      cta: "Start 7-day free trial",
    });
  });

  it("trial used: membership copy", () => {
    const c = planCopy(false);
    assert.equal(c.h1, "Start your membership.");
    assert.equal(c.cta, "Start Coaching");
    assert.equal(c.lead, "Your free trial has been used. Billing starts today.");
  });

  it("loading and hint copy", () => {
    assert.equal(CTA_LOADING, "Opening secure checkout…");
    // The provider's name and the tax wording come from the adapter's static facts, never from this copy.
    const tax = BILLING_PROVIDER_INFO.pricesIncludeTax ? ", tax included" : "; tax added at checkout where it applies";
    assert.equal(CHECKOUT_HINT, `Secure checkout by ${BILLING_PROVIDER_INFO.displayName}. Prices in USD${tax}.`);
  });
});

describe("planCard", () => {
  it("monthly", () => {
    assert.deepEqual(planCard("monthly"), { name: "Coaching", note: "Cancel any time", price: "$5", per: "/ month" });
  });
  it("yearly", () => {
    assert.deepEqual(planCard("yearly"), { name: "Coaching", note: "About $4.17 a month", price: "$50", per: "/ year" });
  });
  it("the yearly discount label", () => {
    assert.equal(yearlyDiscountLabel(), "−17%");
  });
});

describe("planTimeline", () => {
  it("trial: five rows, Every game is tall, Day 8 names the charge date", () => {
    const rows = planTimeline({ trialEligible: true, chargeDateLabel: "6 Nov", providers: "Chess.com" });
    assert.deepEqual(
      rows.map((r) => [r.when, r.what, r.tall]),
      [
        ["Today", "Your recent Chess.com games are analysed", false],
        ["Tomorrow", "Your first puzzle set, built from your mistakes", false],
        ["Week 1", "Your Weakness Profile shows your top patterns", false],
        ["Every game", "A coach review within a minute", true],
        ["Day 8", "First charge, unless you cancel before 6 Nov", false],
      ],
    );
  });

  it("phones show three short rows (V3iPhoneOnbPlan)", () => {
    const rows = planTimeline({ trialEligible: true, chargeDateLabel: "6 Nov", providers: "Chess.com" }).filter((r) => r.short);
    assert.deepEqual(
      rows.map((r) => [r.when, r.short]),
      [
        ["Today", "Recent games analysed"],
        ["Tomorrow", "First puzzles from your mistakes"],
        ["Week 1", "Weakness Profile ready"],
      ],
    );
  });

  it("trial used: no Day 8 row", () => {
    const rows = planTimeline({ trialEligible: false, chargeDateLabel: null, providers: "Lichess" });
    assert.equal(rows.length, 4);
    assert.ok(!rows.some((r) => r.when === "Day 8"));
    assert.equal(rows[0]!.what, "Your recent Lichess games are analysed");
  });

  it("no linked account", () => {
    assert.equal(planTimeline({ trialEligible: true, chargeDateLabel: "6 Nov", providers: null })[0]!.what, "Your games are analysed as you play them");
  });
});

describe("providersLabel", () => {
  it("names the linked providers", () => {
    assert.equal(providersLabel([]), null);
    assert.equal(providersLabel(["chesscom"]), "Chess.com");
    assert.equal(providersLabel(["lichess", "chesscom", "lichess"]), "Chess.com and Lichess");
  });
});

describe("planBanner", () => {
  it("failed card", () => {
    assert.deepEqual(planBanner({ status: "failed" }), { tone: "bad", text: "Card wasn't accepted. Nothing was charged.", testId: "onb-plan-failed" });
  });
  it("abandoned checkout", () => {
    assert.deepEqual(planBanner({ resume: "abandoned" }), { tone: "info", text: "Checkout wasn't finished. Pick a plan to try again.", testId: "onb-plan-abandoned" });
  });
  it("a failed card wins; nothing otherwise", () => {
    assert.equal(planBanner({ status: "failed", resume: "abandoned" })?.tone, "bad");
    assert.equal(planBanner({}), null);
    assert.equal(planBanner({ status: "succeeded" }), null);
  });
});

describe("checkoutErrorView", () => {
  it("maps each §4.6 code", () => {
    assert.deepEqual(checkoutErrorView("already_subscribed"), { kind: "navigate", to: "done" });
    assert.deepEqual(checkoutErrorView("payment_update_required"), { kind: "navigate", to: "portal" });
    assert.deepEqual(checkoutErrorView("not_configured"), { kind: "unavailable", text: "This plan is not available right now." });
    assert.deepEqual(checkoutErrorView("rate_limited"), { kind: "countdown" });
    for (const code of ["upstream_unavailable", "internal", "network"]) assert.equal(checkoutErrorView(code).kind, "retry");
  });
});

describe("tester 6c9fb11e F2: Lifetime chosen on /pricing (owner: the plan step does not advertise it by default)", () => {
  it("planChoiceParam: monthly, yearly or lifetime; anything else is the default", () => {
    assert.equal(planChoiceParam("lifetime"), "lifetime");
    assert.equal(planChoiceParam("yearly"), "yearly");
    assert.equal(planChoiceParam("monthly"), "monthly");
    for (const v of [undefined, null, "", "LIFETIME", "weekly", "lifetime "]) assert.equal(planChoiceParam(v), "monthly", String(v));
  });

  it("regression: F2 (lifetime-unreachable): the picker offers Lifetime only when arrived with plan=lifetime", () => {
    assert.deepEqual(planChoices("lifetime"), ["monthly", "yearly", "lifetime"]);
    assert.deepEqual(planChoices("yearly"), ["monthly", "yearly"]);
    assert.deepEqual(planChoices("monthly"), ["monthly", "yearly"]);
  });

  it("lifetime copy: one-time $200, no trial, the 15-day money-back guarantee, whatever the trial eligibility", () => {
    for (const eligible of [true, false]) {
      const c = planCopy(eligible, "lifetime");
      assert.equal(c.h1, "Get lifetime access.");
      assert.equal(c.cta, "Get lifetime · $200");
      assert.match(c.lead, /\$200 once/);
      assert.match(c.lead, /No free trial; the 15-day money-back guarantee applies\./);
      assert.match(c.leadShort, /15-day money-back guarantee/);
      assert.doesNotMatch(`${c.h1} ${c.lead} ${c.leadShort}`, /7-day|trial (starts|ends)|nothing is charged today/i);
    }
    // The subscription copy is unchanged.
    assert.deepEqual(planCopy(true, "yearly"), planCopy(true));
  });

  it("lifetime card, terms line and timeline: paid once, no Day 8 charge row", () => {
    assert.deepEqual(planCard("lifetime"), { name: "Coaching", note: "Pay once. Yours for life.", price: "$200", per: "once" });
    assert.equal(planTermsText("lifetime"), "Billed $200 once today. No renewals.");
    assert.equal(planTermsText("monthly"), null, "subscriptions keep TrialTermsLine");
    assert.equal(trialOffered(true, "lifetime"), false);
    assert.equal(trialOffered(true, "yearly"), true);
    assert.equal(trialOffered(false, "monthly"), false);
  });
});

describe("tester 6c9fb11e 1d: the plan card's rows say what /pricing says", () => {
  it("regression: 1d (coach-unlimited): no 'unlimited' claim; the coach row is fair use, as on /pricing", () => {
    assert.equal(PLAN_STEP_FEATURES.length, 4);
    for (const f of PLAN_STEP_FEATURES) assert.doesNotMatch(f, /unlimited/i);
    assert.ok(PLAN_STEP_FEATURES.includes("Ask the coach about any move, fair use applies"));
    // The same words as the pricing row ("Ask the coach" · "About any move, fair use applies").
    const coach = PLAN_FEATURE_ROWS.find((r) => r.id === "coach");
    assert.ok(coach);
    assert.equal(`${coach.title} ${coach.detail.toLowerCase()}`, "Ask the coach about any move, fair use applies");
  });
});

describe("planStepViews: the server formats every option the client step switches between (ci-resume, bundle budgets)", () => {
  const now = new Date("2026-10-30T12:00:00.000Z");
  const base = { trialEligible: true, chargeDateLabel: "6 Nov", providers: "Chess.com", timeZone: "UTC", now };

  it("one view per offered option, each the same as the per-plan helpers", () => {
    const v = planStepViews({ ...base, initialPlan: "monthly" });
    assert.deepEqual(Object.keys(v.plans), planChoices("monthly"));
    for (const plan of ["monthly", "yearly"] as const) {
      const view = v.plans[plan]!;
      assert.deepEqual(view.copy, planCopy(true, plan));
      assert.deepEqual(view.card, planCard(plan));
      assert.deepEqual(view.timeline, planTimeline({ trialEligible: true, chargeDateLabel: "6 Nov", providers: "Chess.com" }));
    }
    assert.equal(v.yearlyDiscount, yearlyDiscountLabel());
    assert.equal(v.checkoutHint, CHECKOUT_HINT);
  });

  it("the terms line is TrialTermsLine's text (today + 7 days in the viewer's zone); lifetime has its own line", () => {
    const v = planStepViews({ ...base, initialPlan: "lifetime", timeZone: "Asia/Kolkata" });
    assert.deepEqual(Object.keys(v.plans), ["monthly", "yearly", "lifetime"]);
    const date = shortDateLabel(trialChargeDateFrom(now), "Asia/Kolkata");
    assert.equal(v.plans.monthly!.terms, trialTermsText({ trial: true, interval: "month", chargeDateLabel: date }));
    assert.equal(v.plans.yearly!.terms, trialTermsText({ trial: true, interval: "year", chargeDateLabel: date }));
    assert.equal(v.plans.lifetime!.terms, planTermsText("lifetime"));
    // Lifetime never has a trial, so no "Day 8" charge row.
    assert.ok(!v.plans.lifetime!.timeline.some((r) => r.when === "Day 8"));
    assert.ok(v.plans.monthly!.timeline.some((r) => r.when === "Day 8"));
  });

  it("trial used: no trial wording on any option", () => {
    const v = planStepViews({ ...base, trialEligible: false, chargeDateLabel: null, initialPlan: "monthly" });
    assert.equal(v.plans.monthly!.copy.cta, "Start Coaching");
    assert.ok(!v.plans.monthly!.timeline.some((r) => r.when === "Day 8"));
    assert.doesNotMatch(v.plans.monthly!.terms, /won't be charged/);
  });
});
