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
    assert.ok(t.includes("We couldn't find that checkout."), t);
    assert.match(html, /data-testid="onb-activating-see-plans"[^>]*|href="\/onboarding\/plan"/);
    assert.match(html, /href="\/onboarding\/plan"/);
    assert.doesNotMatch(html, /<form[^>]*action=/);
    assert.ok(!/card saved|Nothing is charged|19 Nov|Check Again/i.test(t), t);
  });
});
