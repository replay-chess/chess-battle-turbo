// ActivationCard copy (phase-04 plan §4.7, §4.9). Server-rendered: the success card's body never repeats its title.
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { before, describe, it } from "node:test";

(globalThis as unknown as { React: typeof React }).React = React;
let mod: typeof import("./ActivationCard");
before(async () => {
  mod = await import("./ActivationCard");
});

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("ActivationCard success copy", () => {
  it("regression: paid-success-duplicate-body (FIX-1): a paid onboarding activation says what's next, not the title again", () => {
    const html = renderToStaticMarkup(
      React.createElement(mod.ActivationCard, { kind: "onboarding", phase: "success", isTrial: false, chargeDateLabel: null, supportHref: "/contact", continueHref: "/onboarding/done" }),
    );
    const t = text(html);
    assert.equal(t.split("Your membership is active.").length - 1, 1, t);
    assert.ok(t.includes(mod.PAID_SUCCESS_BODY));
    const trial = text(
      renderToStaticMarkup(
        React.createElement(mod.ActivationCard, { kind: "onboarding", phase: "success", isTrial: true, chargeDateLabel: "19 Nov", supportHref: "/contact", continueHref: "/onboarding/done" }),
      ),
    );
    assert.ok(trial.includes("Your free trial has started."));
    assert.ok(trial.includes("7 days free. First charge on 19 Nov unless you cancel before then."));
  });
});

describe("ActivationCard not_found (tester F2, 975dac41)", () => {
  it("a checkout_id that is not the viewer's latest: 'No open checkout for this link', a way back to /pricing, never a plan or a saved card", () => {
    for (const kind of ["checkout", "onboarding"] as const) {
      for (const isTrial of [true, false]) {
        const html = renderToStaticMarkup(
          React.createElement(mod.ActivationCard, {
            kind,
            phase: "not_found",
            isTrial,
            chargeDateLabel: "19 Nov",
            priceLabel: "$200",
            reference: "chk_1234…90",
            waitedLabel: "2 min",
            supportHref: "/contact?topic=billing",
            pricingHref: kind === "checkout" ? "/pricing" : "/onboarding/plan",
          }),
        );
        const t = text(html).replace(/&#x27;/g, "'");
        // Tester ff067f6b: true for a made-up id and for the member's own superseded checkout alike.
        assert.ok(t.includes("No open checkout for this link."), t);
        assert.ok(!/doesn't match a checkout on your account/i.test(t), t);
        assert.ok(!/card was saved|card saved|\$|19 Nov|chk_|Still activating|Activating|Confirming/i.test(t), `${kind}/${isTrial}: ${t}`);
        assert.match(html, /data-state="not_found"/);
        if (kind === "checkout") assert.match(html, /href="\/pricing"/);
      }
    }
  });
});

// Tester F3 (6c9fb11e, account D): an abandoned checkout (provider status open), and the first paint, read "Card saved,
// nothing charged today", then "Your card was saved, but…" forever. A card is mentioned only once the provider said so.
describe("ActivationCard: a card is mentioned only when it is true (tester F3, 6c9fb11e)", () => {
  const CARD = /card saved|card was saved|card was submitted|Nothing is charged today|Confirming/i;
  const render = (over: Record<string, unknown>) =>
    text(
      renderToStaticMarkup(
        React.createElement(mod.ActivationCard, { kind: "checkout", phase: "polling", isTrial: true, chargeDateLabel: "31 Dec", supportHref: "/contact", pricingHref: "/pricing", ...over } as never),
      ),
    ).replace(/&#x27;/g, "'");

  it("first paint and not yet asked: polling and stalled say nothing about a card or a payment", () => {
    for (const kind of ["checkout", "onboarding"] as const) {
      for (const isTrial of [true, false]) {
        for (const phase of ["polling", "stalled"] as const) {
          const t = render({ kind, isTrial, phase });
          assert.ok(!CARD.test(t), `${kind}/${isTrial}/${phase}: ${t}`);
          assert.match(t, /payment page/i);
        }
      }
    }
  });

  it("confirming (the provider has the submitted checkout): 'Confirming', and for a trial 'Nothing is charged today'", () => {
    assert.match(render({ phase: "polling", confirming: true }), /Confirming your card.*Starting your trial….*Nothing is charged today\./);
    assert.match(render({ phase: "stalled", confirming: true }), /Your card was submitted, but the confirmation hasn't reached us yet\. Nothing is charged before 31 Dec\./);
  });

  it("unpaid (provider status open): 'Checkout wasn't finished', nothing charged, back to the payment page while it is fresh, else the plans", () => {
    const resume = "https://pay.example.invalid/checkout/abc";
    const html = renderToStaticMarkup(
      React.createElement(mod.ActivationCard, { kind: "checkout", phase: "unpaid", isTrial: true, chargeDateLabel: "31 Dec", supportHref: "/contact", pricingHref: "/pricing", resumeHref: resume } as never),
    );
    const t = text(html).replace(/&#x27;/g, "'");
    assert.ok(t.includes("Checkout wasn't finished.") && t.includes("Nothing was charged."), t);
    assert.ok(!CARD.test(t) && !t.includes("31 Dec"), t);
    assert.match(html, /data-state="unpaid"/);
    assert.match(html, new RegExp(`href="${resume}"[^>]*data-testid="activation-resume"|data-testid="activation-resume"[^>]*href="${resume}"`));
    assert.match(html, /href="\/pricing"/);
    const noResume = renderToStaticMarkup(
      React.createElement(mod.ActivationCard, { kind: "checkout", phase: "unpaid", isTrial: false, chargeDateLabel: null, supportHref: "/contact", pricingHref: "/pricing", resumeHref: null } as never),
    );
    assert.doesNotMatch(noResume, /activation-resume/);
    assert.match(noResume, /data-testid="activation-see-plans"/);
  });

  it("failed: a declined card and an expired checkout read differently; neither claims a saved card", () => {
    assert.match(render({ phase: "failed", failReason: "declined" }), /Card wasn't accepted\./);
    const expired = render({ phase: "failed", failReason: "cancelled" });
    assert.match(expired, /Checkout expired\./);
    assert.ok(!/Card wasn't accepted|card saved|card was saved/i.test(expired), expired);
  });
});
