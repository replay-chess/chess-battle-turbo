// The P7 fallback (phase-09 plan §2.3 row P7, §4.1 `limit`, §4.5 `paywalled`): the pricing link with redirect_url
// built by P1's paywall builder, the price from lib/billing/plans.ts (a legacy member sees their own), the labels, and
// the rendered action.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RenewAction, renewHref, renewLabel, renewPriceLabel } from "./renew";

describe("renewHref", () => {
  it("sends the trial offer to reason=required and every lapse to reason=ended, with redirect_url", () => {
    assert.equal(renewHref("trial_available", "/play?tab=bot"), "/pricing?reason=required&redirect_url=%2Fplay%3Ftab%3Dbot");
    for (const r of ["trial_used", "expired", "payment_failed"] as const) {
      assert.equal(renewHref(r, "/join/ABCD2345"), "/pricing?reason=ended&redirect_url=%2Fjoin%2FABCD2345");
    }
  });

  it("drops a redirect that is not a same-site path", () => {
    assert.equal(renewHref("expired", "https://evil.example/x"), "/pricing?reason=ended");
    assert.equal(renewHref("expired", "//evil.example"), "/pricing?reason=ended");
    assert.equal(renewHref("trial_available", null), "/pricing?reason=required");
  });
});

describe("renewPriceLabel / renewLabel", () => {
  it("defaults to the monthly plan", () => {
    assert.equal(renewPriceLabel(), "$4.99 / month");
    assert.equal(renewPriceLabel({ priceCents: null, interval: null }), "$4.99 / month");
  });

  it("uses the member's own plan (legacy $8, yearly)", () => {
    assert.equal(renewPriceLabel({ priceCents: 800, interval: "month" }), "$8 / month");
    assert.equal(renewPriceLabel({ priceCents: 5000, interval: "year" }), "$50 / year");
  });

  it("labels each reason in Title Case", () => {
    assert.equal(renewLabel("trial_available"), "Start Free Trial");
    assert.equal(renewLabel("trial_used"), "Renew");
    assert.equal(renewLabel("expired", { withPrice: true }), "Renew · $4.99 / month");
    assert.equal(renewLabel("expired", { withPrice: true, price: { priceCents: 800, interval: "month" } }), "Renew · $8 / month");
    assert.equal(renewLabel("payment_failed"), "Update Payment Method");
  });
});

describe("RenewAction", () => {
  it("renders one link styled as the kit's large primary button", () => {
    const html = renderToStaticMarkup(createElement(RenewAction, { reason: "expired", redirectPath: "/play", withPrice: true, block: true }));
    assert.match(html, /^<a [^>]*href="\/pricing\?reason=ended&amp;redirect_url=%2Fplay"/);
    assert.match(html, /data-testid="renew-primary"/);
    assert.match(html, /data-reason="expired"/);
    assert.match(html, /min-h-12/);
    assert.match(html, /w-full/);
    assert.match(html, />Renew · \$4\.99 \/ month<\/a>$/);
    assert.equal((html.match(/<a /g) ?? []).length, 1);
  });

  it("offers the trial to someone who never had one", () => {
    const html = renderToStaticMarkup(createElement(RenewAction, { reason: "trial_available", redirectPath: "/join/ABCD2345" }));
    assert.match(html, /href="\/pricing\?reason=required&amp;redirect_url=%2Fjoin%2FABCD2345"/);
    assert.match(html, />Start Free Trial<\/a>$/);
  });
});
