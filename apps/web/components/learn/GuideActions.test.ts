// The legends guide's pure parts (phase-08 plan S12): path-row targets per visitor and the CTA telemetry target.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";

(globalThis as unknown as { React: typeof React }).React = React;
const m = await import("./GuideActions");

const ROW = { slug: "morphy-opera-game", legendSlug: "paul-morphy" };

describe("guide", () => {
  it("members open the lesson from the guide; everyone else the legend's page", () => {
    assert.equal(m.pathRowHref("member", ROW), "/learn/lessons/morphy-opera-game?from=guide");
    for (const k of ["out", "none", "lapsed"] as const) assert.equal(m.pathRowHref(k, ROW), "/legends/paul-morphy");
  });
  it("the CTA label never doubles the article", () => {
    assert.equal(m.startWithLabel("The Opera Game"), "Start with the Opera Game");
    assert.equal(m.startWithLabel("Opera Game"), "Start with the Opera Game");
  });
  it("guide_cta_clicked.target follows the visitor", () => {
    assert.equal(m.guideCtaTarget("member"), "lesson");
    assert.equal(m.guideCtaTarget("out"), "signup");
    assert.equal(m.guideCtaTarget("none"), "pricing");
    assert.equal(m.guideCtaTarget("lapsed"), "pricing");
  });
});
