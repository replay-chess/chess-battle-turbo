// MemberCta (P8 plan §4 "Visitor kinds", D8-18, D8-21): the visitor → label/href table, and one box for all four
// variants: the markup of every variant holds the same four labels in one grid cell, differing only in which one is
// visible, so the button's size never depends on the visitor (no layout shift after hydration). The pixel check of the
// same property is e2e/specs/learn/learn-kit.spec.ts on /dev/ui/sections/learn.
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";

(globalThis as unknown as { React: typeof React }).React = React;
const { MemberCta, ctaTarget, RENEW_CTA_LABEL, SIGN_UP_PATH, TRIAL_CTA_LABEL } = await import("./MemberCta");
const { VISITOR_KINDS } = await import("@/lib/auth/client-hint");

const SPEC = { memberHref: "/play/legend/kasparov-topalov-1999?entry=detail", memberLabel: "Play This Position" };
const BACK = encodeURIComponent(SPEC.memberHref);

describe("ctaTarget", () => {
  it("follows the plan's visitor table", () => {
    assert.deepEqual(ctaTarget("out", SPEC), { label: "Start 7-day Free Trial", href: `${SIGN_UP_PATH}?redirect_url=${BACK}` });
    assert.deepEqual(ctaTarget("none", SPEC), { label: "Start 7-day Free Trial", href: `/pricing?reason=required&redirect_url=${BACK}` });
    assert.deepEqual(ctaTarget("lapsed", SPEC), { label: "Renew · $4.99/month", href: `/pricing?reason=ended&redirect_url=${BACK}` });
    assert.deepEqual(ctaTarget("member", SPEC), { label: "Play This Position", href: SPEC.memberHref });
    assert.equal(TRIAL_CTA_LABEL, "Start 7-day Free Trial");
    assert.equal(RENEW_CTA_LABEL, "Renew · $4.99/month", "the price comes from BILLING_PLANS");
  });

  it("returns to `returnTo` when given and takes per-visitor label overrides", () => {
    const t = ctaTarget("out", { ...SPEC, returnTo: "/learn/lessons/morphy-opera-game", labels: { out: "Start Your 7-day Free Trial to Play" } });
    assert.equal(t.href, `${SIGN_UP_PATH}?redirect_url=%2Flearn%2Flessons%2Fmorphy-opera-game`);
    assert.equal(t.label, "Start Your 7-day Free Trial to Play");
    assert.equal(ctaTarget("member", { ...SPEC, labels: { out: "x" } }).label, "Play This Position");
  });
});

/** The markup with the visible-variant marks removed: what must be identical across visitors. */
function box(html: string): string {
  return html
    .replace(/ href="[^"]*"/, "")
    .replace(/ data-visitor="[a-z]+"/, "")
    .replace(/ invisible/g, "")
    .replace(/ aria-hidden="true"/g, "");
}

describe("MemberCta markup", () => {
  const render = (visitor?: (typeof VISITOR_KINDS)[number]) => renderToStaticMarkup(React.createElement(MemberCta, { ...SPEC, visitor }));

  it("renders the signed-out variant when nothing is forced (the static HTML)", () => {
    const html = render();
    assert.match(html, /data-visitor="out"/);
    assert.match(html, new RegExp(`href="${SIGN_UP_PATH.replace("/", "\\/")}\\?redirect_url=`));
  });

  it("holds all four labels in one grid cell, exactly one visible, in every variant", () => {
    const boxes = new Set<string>();
    for (const k of VISITOR_KINDS) {
      const html = render(k);
      assert.match(html, new RegExp(`data-visitor="${k}"`));
      const labels = [...html.matchAll(/<span class="([^"]*)"(?: aria-hidden="true")? data-cta-label="([a-z]+)">([^<]*)<\/span>/g)];
      assert.deepEqual(labels.map((m) => m[2]), [...VISITOR_KINDS], "the four labels, in a fixed order");
      for (const m of labels) {
        assert.ok(m[1]!.includes("[grid-area:1/1]"), "every label sits in the same grid cell");
        assert.equal(m[1]!.includes("invisible"), m[2] !== k, `${m[2]} visible only for ${k}`);
      }
      assert.equal((html.match(/aria-hidden="true"/g) ?? []).length, 3, "the three hidden labels are out of the accessible name");
      boxes.add(box(html));
    }
    assert.equal(boxes.size, 1, "identical markup apart from the visible label and the href");
  });

  it("is a link to the member href with the lg button classes", () => {
    const html = render("member");
    assert.match(html, /^<a /);
    assert.match(html, new RegExp(`href="${SPEC.memberHref.replace(/[?]/g, "\\?")}"`));
    assert.match(html, /min-h-12/, "lg: the boards' 48 px primary button");
  });
});
