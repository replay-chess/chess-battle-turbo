// The Membership copy (phase-10 plan §4.15-4.17): every state's plan card on views DERIVED from fixture rows
// (./fixtures.ts → deriveMembershipView), the board's exact lines; the actions per state; the dialogs' words; the
// provider is never named; the refund wording lives in one constant.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { CANCEL_FEEDBACK_VALUES } from "@repo/contracts/http/billing.plain";
import {
  CANCEL_REASON_LABELS,
  LIFETIME_REFUND_NOTE,
  REFUND_POLICY,
  cancelKeepNote,
  cardLine,
  includedList,
  pastDueBanner,
  planActions,
  lifetimeOfferNote,
  planCardCopy,
  switchEstimateText,
  trialStrip,
} from "./copy";
import { BILLING_PROVIDER_INFO } from "@/lib/billing/providers/info";
import { deriveMembershipView } from "@/lib/billing/membership-view";
import { DEMO_CATALOG, DEMO_NOW, DEMO_ROWS, DEMO_TZ, demoView } from "./fixtures";

const ctx = { timeZone: DEMO_TZ, now: DEMO_NOW };
const card = (state: string) => planCardCopy(demoView(state), ctx);
const labels = (state: string) => planActions(demoView(state), ctx).map((a) => a.label);

describe("plan card per state (§4.15 table)", () => {
  // fix-r7 / fix-r8 (staging: "Renews on Nov 22, 2026", then "Renewal due Nov 22, 2026", read on 17 Dec 2026): a period
  // end already past is not a renewal to come; the card says the renewal is pending and that the period ended then.
  it("an active plan whose period end has passed says the renewal is pending, never a date to come", () => {
    const late = { timeZone: DEMO_TZ, now: new Date("2026-12-17T10:00:00.000Z") };
    assert.equal(planCardCopy(demoView("active"), late).sub, "We haven't been able to confirm your renewal yet. Your access continues.");
    assert.equal(planCardCopy(demoView("lifetime"), late).sub, LIFETIME_REFUND_NOTE, "nothing renews: no renewal line at any date");
    assert.doesNotMatch(planCardCopy(demoView("active"), late).sub, /Nov 2026/, "no stale date");
    assert.equal(planCardCopy(demoView("active_yearly"), late).sub, "Renews on 30 Oct 2027");
  });
  it("active / active_yearly: the lifetime offer beside the switch", () => {
    assert.deepEqual(card("active"), { title: "Coaching", line: "$5 a month", sub: "Renews on 12 Nov 2026" });
    assert.deepEqual(card("active_yearly"), { title: "Coaching · yearly", line: "$50 a year", sub: "Renews on 30 Oct 2027" });
    assert.deepEqual(labels("active"), ["Switch to yearly · save 17%", "Get lifetime · $200", "Manage billing", "Cancel membership"]);
    assert.deepEqual(labels("active_yearly"), ["Switch to monthly", "Get lifetime · $200", "Manage billing", "Cancel membership"]);
    assert.equal(lifetimeOfferNote(demoView("active")), "Your subscription ends when you switch; unused days of your last payment are refunded.");
  });

  it("lifetime: paid once, no renewal date, Manage billing and Billing history only", () => {
    assert.deepEqual(card("lifetime"), { title: "Coaching · lifetime", line: "Paid once · yours for life", sub: LIFETIME_REFUND_NOTE });
    assert.equal(LIFETIME_REFUND_NOTE, "No renewals, nothing more to pay. Changed your mind? You can get your money back within 15 days of the first payment, once per person: write to hello@playchess.tech.");
    assert.deepEqual(labels("lifetime"), ["Manage billing", "Billing history"]);
    assert.deepEqual(planActions(demoView("lifetime"), ctx).map((a) => a.key), ["manage", "history"], "no cancel, no switch, no pause, no lifetime offer");
    assert.equal(lifetimeOfferNote(demoView("lifetime")), null);
  });

  it("trial: day 3 of 7, 5 days left, first charge 21 Oct (day + daysLeft = 8)", () => {
    assert.deepEqual(card("trial"), {
      title: "Coaching",
      line: "Trial · 5 days left · first charge $5 on 21 Oct",
      sub: "Cancel before 21 Oct and you won't be charged. One free trial per person.",
    });
    assert.deepEqual(trialStrip(demoView("trial"), ctx), { text: "DAY 3 OF 7 · FIRST CHARGE 21 OCT", label: "Day 3 of 7", day: 3, of: 7 });
    assert.deepEqual(labels("trial"), ["Switch to yearly · save 17%", "Get lifetime · $200", "Manage billing", "Cancel trial"]);
  });

  it("trial_cancelled / cancelling / switching", () => {
    assert.deepEqual(card("trial_cancelled"), { title: "Coaching", line: "Your trial ends on 21 Oct", sub: "You won't be charged. Everything works until then." });
    assert.deepEqual(labels("trial_cancelled"), ["Keep my trial", "Manage billing"]);
    assert.deepEqual(card("cancelling"), {
      title: "Coaching",
      line: "Ends on 12 Nov 2026",
      sub: "You cancelled on 15 Oct. Everything stays until then; nothing more is charged.",
    });
    assert.deepEqual(labels("cancelling"), ["Resume membership", "Manage billing"]);
    assert.deepEqual(card("switching"), { title: "Coaching · yearly", line: "$50 a year until 30 Oct 2027", sub: "Then $5 a month. The switch happens at renewal." });
    assert.deepEqual(labels("switching"), ["Keep yearly", "Get lifetime · $200", "Manage billing"]);
  });

  it("past_due: the banner without a retry date (unknown), Update payment + Get support", () => {
    assert.deepEqual(card("past_due"), { title: "Coaching", line: "Payment issue", sub: "Access until 12 Nov 2026 while we retry" });
    assert.equal(pastDueBanner(demoView("past_due"), ctx), "Your card was declined on 12 Oct. We're retrying it. You keep your membership until 12 Nov.");
    assert.deepEqual(labels("past_due"), ["Update payment", "Get support"]);
  });

  it("expired / free: renew or start the trial, the + list", () => {
    assert.deepEqual(card("expired"), {
      title: "Coaching",
      line: "Ended on 12 Oct 2026",
      sub: "Your free trial has been used. Your games, reviews and Mistake Bank are all still here",
    });
    assert.deepEqual(labels("expired"), ["Renew · $5 a month", "Billing history"]);
    assert.deepEqual(card("free"), { title: "No membership", line: "Checkout not finished", sub: "Start your 7-day free trial to analyse your games" });
    assert.deepEqual(labels("free"), ["Start 7-day free trial", "See what's included"]);
    assert.deepEqual(includedList(demoView("free")), { title: "Your membership includes", mark: "plus" });
    assert.deepEqual(includedList(demoView("active")), { title: "Included in your membership", mark: "check" });
  });

  it("fix-r23 B, the paywall off and no plan: free for now — no trial to start, no price, the ✓ list", () => {
    const v = deriveMembershipView(DEMO_ROWS.free!, DEMO_NOW, { catalog: DEMO_CATALOG, timeZone: DEMO_TZ, paywallOff: true });
    assert.deepEqual(planCardCopy(v, ctx), { title: "Coaching", line: "Free for now", sub: "Everything is included. There is nothing to pay." });
    assert.deepEqual(planActions(v, ctx), []);
    assert.deepEqual(includedList(v), { title: "Included in your membership", mark: "check" });
  });

  it("paused: active and scheduled phases (D6 copy: the skipped month is the one at the pause start)", () => {
    assert.deepEqual(card("paused"), {
      title: "Coaching",
      line: "Paused until 14 Nov",
      sub: "No charge in October. Everything resumes on 14 Nov. Your games and Mistake Bank stay as they are.",
    });
    assert.deepEqual(labels("paused"), ["Resume now", "Manage billing"]);
    assert.deepEqual(card("paused_scheduled"), { title: "Coaching", line: "Pause starts 12 Nov · resumes 12 Dec", sub: "Everything works until 12 Nov. No charge in November." });
    assert.deepEqual(labels("paused_scheduled"), ["Cancel pause", "Manage billing"]);
  });
});

describe("billing card, dialogs", () => {
  it("card line (declined while past due)", () => {
    assert.equal(cardLine({ network: "visa", last4: "4242", expMonth: "08", expYear: "2028", declined: false }), "Visa ending 4242 · expires 08/28");
    assert.equal(cardLine({ network: "visa", last4: "4242", expMonth: "08", expYear: "2028", declined: true }), "Visa ending 4242 · declined");
    assert.equal(cardLine(null), "No card on file yet");
  });

  it("the cancel reasons follow CANCEL_FEEDBACK_VALUES; the keep note carries the one refund sentence", () => {
    assert.deepEqual(Object.keys(CANCEL_REASON_LABELS), [...CANCEL_FEEDBACK_VALUES]);
    assert.equal(cancelKeepNote(demoView("active"), false, ctx), `You keep your membership until 12 Nov 2026. ${REFUND_POLICY}`);
    assert.equal(cancelKeepNote(demoView("trial"), true, ctx), "Your trial ends on 21 Oct. You won't be charged.");
    // The upgrade estimate (the normal case: the provider has no exact preview).
    assert.deepEqual(switchEstimateText(2, "yearly", 4565), { amount: "About $45.65", body: "$50 for the year minus your unused time (about $2). The exact amount is on your receipt." });
    assert.deepEqual(switchEstimateText(0, "yearly", null), { amount: "$50 minus your unused time", body: "$50 for the year minus your unused time. The exact amount is on your receipt." });
  });

  it("is provider-neutral: no copy names the payment provider, and the refund wording is in one place", () => {
    const src = readFileSync(new URL("./copy.ts", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    assert.equal(src.includes(BILLING_PROVIDER_INFO.displayName), false, "no copy names the provider");
    assert.equal(src.split("money back").length - 1, 1, "the refund wording is one string (REFUND_POLICY)");
    // verify-1 m18: the published Terms promise a MONEY_BACK_DAYS-day guarantee; the membership copy never says otherwise.
    assert.equal(/no refund/i.test(src), false);
    assert.match(REFUND_POLICY, /within 15 days of the first payment, once per person/);
  });
});

// fix-r10 item 3 (staging e3085453: "Switch to yearly … Prorated today" offered while the renewal was unconfirmed): no
// plan switch while the period end has passed; manage billing and cancel stay; it returns with a new period.
describe("plan switch while the renewal is unconfirmed", () => {
  it("active and yearly plans offer no switch once the period end has passed", () => {
    for (const state of ["active", "active_yearly"]) {
      const view = demoView(state);
      const after = new Date(Date.parse(view.periodEnd!) + 60_000);
      const keys = planActions(view, { ...ctx, now: after }).map((a) => a.key);
      assert.ok(!keys.includes("switch_plan"), `${state}: no switch`);
      assert.ok(keys.includes("cancel"), `${state}: cancel stays`);
      assert.ok(planActions(view, ctx).some((a) => a.key === "switch_plan"), `${state}: offered before the end`);
    }
  });
});
