// Activating's form works before hydration (INTEGRATE-2 regression): a tap on Continue before React hydrated posted
// /onboarding/activating to itself (a reload of the same step) instead of opening Done. The server markup now carries
// action="/onboarding/done" method="get" for the continue phases; a stalled card has no action (it reloads itself).
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { before, describe, it } from "node:test";

// tsx compiles the component's JSX with the classic runtime (Next's tsconfig says "preserve").
(globalThis as unknown as { React: typeof React }).React = React;
let ActivatingPanel: typeof import("./ActivatingStep").ActivatingPanel;
let activatingFormAction: typeof import("./ActivatingStep").activatingFormAction;
before(async () => {
  ({ ActivatingPanel, activatingFormAction } = await import("./ActivatingStep"));
});
const createElement = React.createElement;

const base = {
  isTrial: true,
  chargeDateLabel: "19 Nov",
  checking: false,
  supportHref: "/contact?topic=billing",
  planHref: "/onboarding/plan?status=failed&plan=monthly",
  importCard: null,
  board: null,
};

describe("Activating form without JavaScript", () => {
  it("continue phases submit to Done with GET; stalled has no action", () => {
    assert.equal(activatingFormAction("success"), "/onboarding/done");
    assert.equal(activatingFormAction("polling"), "/onboarding/done");
    assert.equal(activatingFormAction("stalled"), undefined);
  });

  it("the server markup of the success card carries the action", () => {
    const html = renderToStaticMarkup(createElement(ActivatingPanel, { ...base, phase: "success" }));
    assert.match(html, /<form[^>]*action="\/onboarding\/done"[^>]*method="get"|<form[^>]*method="get"[^>]*action="\/onboarding\/done"/);
    const stalled = renderToStaticMarkup(createElement(ActivatingPanel, { ...base, phase: "stalled" }));
    assert.doesNotMatch(stalled, /<form[^>]*action=/);
  });
});

describe("Activating not_found (tester F2, 975dac41)", () => {
  it("a checkout that is not the viewer's: the neutral card, See Plans → the plan step, no form action, nothing about a card", () => {
    assert.equal(activatingFormAction("not_found"), undefined);
    const html = renderToStaticMarkup(createElement(ActivatingPanel, { ...base, phase: "not_found" }));
    const t = html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
    assert.ok(t.includes("No open checkout for this link."), t);
    assert.ok(!/doesn't match a checkout on your account/i.test(t), t);
    assert.match(html, /data-testid="onb-activating-see-plans"[^>]*|href="\/onboarding\/plan"/);
    assert.match(html, /href="\/onboarding\/plan"/);
    assert.doesNotMatch(html, /<form[^>]*action=/);
    assert.ok(!/card saved|Nothing is charged|19 Nov|Check Again/i.test(t), t);
  });
});

describe("Activating unpaid (tester F3, 6c9fb11e)", () => {
  it("an abandoned checkout: 'Checkout wasn't finished', back to the payment page or the plan step, no form action, no card", () => {
    assert.equal(activatingFormAction("unpaid"), undefined);
    const html = renderToStaticMarkup(createElement(ActivatingPanel, { ...base, phase: "unpaid", resumeHref: "https://pay.example.invalid/c/1", plansHref: "/onboarding/plan?plan=yearly" } as never));
    const t = html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
    assert.ok(t.includes("Checkout wasn't finished.") && t.includes("Nothing was charged."), t);
    assert.match(html, /data-testid="onb-activating-resume"/);
    assert.match(html, /href="https:\/\/pay\.example\.invalid\/c\/1"/);
    assert.match(html, /href="\/onboarding\/plan\?plan=yearly"/);
    assert.doesNotMatch(html, /<form[^>]*action=/);
    assert.ok(!/card saved|Nothing is charged|Check Again|Continue in Background/i.test(t), t);
  });

  it("first paint (polling, nothing asked yet): no 'Card saved', no 'Nothing is charged today'", () => {
    const html = renderToStaticMarkup(createElement(ActivatingPanel, { ...base, phase: "polling" }));
    const t = html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
    assert.ok(!/card saved|Nothing is charged today|Confirming/i.test(t), t);
  });
});

describe("Activating a lifetime purchase from onboarding (plan=lifetime)", () => {
  it("never a trial: no trial, 'nothing charged today' or charge-date lines in any waiting state", async () => {
    const { isTrialActivation } = await import("./ActivatingStep");
    const { activationPendingFixture } = await import("@repo/contracts/http/fixtures/p04");
    const offered = { ...activationPendingFixture, trial: { active: false, endsAt: null, chargeDate: "2026-12-31T00:00:00.000Z" } };
    assert.equal(isTrialActivation(offered), true, "a subscription checkout that offered a trial");
    assert.equal(isTrialActivation(offered, "lifetime"), false);
    assert.equal(isTrialActivation({ ...offered, plan: { interval: null, priceCents: 20000, lifetime: true } }), false);
    for (const phase of ["polling", "stalled", "unpaid", "failed"] as const) {
      for (const confirming of [true, false]) {
        const html = renderToStaticMarkup(createElement(ActivatingPanel, { ...base, isTrial: isTrialActivation(offered, "lifetime"), phase, confirming, planHref: "/onboarding/plan?status=failed&plan=lifetime" } as never));
        const t = html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
        assert.ok(!/trial|Nothing is charged today|19 Nov|card saved/i.test(t), `${phase}/${confirming}: ${t}`);
      }
    }
  });
});
