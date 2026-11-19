// RenewSheet (phase-07 plan §4.6): copy per reason, the B26 paywall targets through paywallUrlFor, the portal for a
// failed payment, the public testids, and a labelled non-modal section.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as unknown as { React: typeof React }).React = React;
let mod: typeof import("./RenewSheet");
before(async () => {
  mod = await import("./RenewSheet");
});

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const RETURN = "/review/cm3k9x2p10007slzpqa8hd4fe/coach?ply=36";

function render(props: Partial<import("./RenewSheet").RenewSheetProps> = {}) {
  return renderToStaticMarkup(
    React.createElement(mod.RenewSheet, {
      reason: "trial_used",
      redirectUrl: RETURN,
      secondary: [
        { label: "Show the engine’s best line", sublabel: "Engine only, no explanation", onSelect: () => {}, icon: mod.RenewSheetIcons.engineLine, testId: "renew-engine-line" },
        { label: "Not now", sublabel: mod.NOT_NOW_SUBLABEL, onSelect: () => {}, icon: mod.RenewSheetIcons.later, testId: "renew-not-now" },
      ],
      ...props,
    }),
  );
}

describe("RenewSheet", () => {
  it("trial_used: the board's sheet (heading, body, Renew · $4.99 / month to pricing?reason=ended with the return path)", () => {
    const html = render();
    const t = text(html);
    assert.ok(t.startsWith("Your membership has ended Your free trial has been used."), t);
    assert.ok(t.includes("Renew membership · $4.99 / month"), t);
    assert.ok(t.includes("Show the engine’s best line Engine only, no explanation"));
    assert.ok(t.includes("Not now Your games and reviews are saved"));
    assert.ok(html.includes(`href="/pricing?reason=ended&amp;redirect_url=${encodeURIComponent(RETURN)}"`), html);
    for (const id of ["renew-sheet", "renew-primary", "renew-engine-line", "renew-not-now"]) assert.ok(html.includes(`data-testid="${id}"`), id);
  });

  it("every reason's copy and target", () => {
    const cases = [
      ["trial_used", "Your membership has ended", "Renew membership · $4.99 / month", "/pricing?reason=ended&amp;redirect_url="],
      ["expired", "Your membership has ended", "Renew membership · $4.99 / month", "/pricing?reason=ended&amp;redirect_url="],
      ["payment_failed", "Your last payment didn’t go through", "Update payment method", "/api/customer-portal"],
      ["trial_available", "Start your free trial", "Start 7-day free trial", "/pricing?reason=required&amp;redirect_url="],
    ] as const;
    for (const [reason, heading, primary, href] of cases) {
      const html = render({ reason });
      assert.ok(text(html).includes(heading), reason);
      assert.ok(text(html).includes(primary), reason);
      assert.ok(html.includes(`href="${href}`), `${reason}: ${html}`);
      assert.ok(html.includes(`data-reason="${reason}"`));
    }
    assert.equal(mod.renewSheetCopy("expired").body, "Renew to keep asking the coach; your games, reviews and Mistake Bank are saved.");
    assert.equal(mod.renewSheetCopy("trial_available").body, "Ask the coach about every game for 7 days, free. Cancel any time.");
  });

  it("a legacy price label; an off-site redirect is dropped", () => {
    assert.ok(text(render({ priceLabel: "$8 / month" })).includes("Renew membership · $8 / month"));
    assert.equal(mod.renewHref("expired", "https://evil.example/x"), "/pricing?reason=ended");
    assert.equal(mod.renewHref("expired", "//evil.example"), "/pricing?reason=ended");
    assert.equal(mod.renewHref("payment_failed", RETURN), mod.CUSTOMER_PORTAL_PATH);
  });

  it("a labelled section, not a dialog; the grab handle and icons are hidden from assistive tech; rows are buttons", () => {
    const html = render();
    const label = /<section aria-labelledby="([^"]+)"/.exec(html)?.[1];
    assert.ok(label, html);
    assert.ok(html.includes(`<h2 id="${label}" tabindex="-1"`), html);
    assert.ok(!/role="dialog"|aria-modal/.test(html));
    assert.ok(html.includes('<div aria-hidden="true" class="h-1 w-9'), "grab handle");
    assert.equal((html.match(/<button type="button"/g) ?? []).length, 2);
    assert.equal((html.match(/<svg[^>]*aria-hidden="true"/g) ?? []).length, 2);
    assert.ok(!render({ grab: false }).includes("h-1 w-9"));
    assert.ok(!render({ secondary: [] }).includes("<button"));
  });

  it("the default price label comes from the catalog", () => {
    assert.equal(mod.DEFAULT_RENEW_PRICE_LABEL, "$4.99 / month");
  });
});
