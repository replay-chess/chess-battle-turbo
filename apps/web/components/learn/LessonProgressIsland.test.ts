// The legend page islands' pure parts (phase-08 plan S6, D8-11, D8-18): reading the legend's row of an LRN-1 answer
// without zod (any drift hides the pill), the pill text, the lessons button's target per visitor and the play label.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";

(globalThis as unknown as { React: typeof React }).React = React;
const m = await import("./LessonProgressIsland");
const { SIGN_UP_PATH } = await import("./MemberCta");

const SUMMARY = {
  legends: [
    {
      legendSlug: "paul-morphy",
      legendShort: "Morphy",
      done: 1,
      total: 1,
      nextSlug: null,
      lessons: [{ slug: "morphy-opera-game", status: "completed", bestStars: 2 }],
    },
    { legendSlug: "bobby-fischer", legendShort: "Fischer", done: 0, total: 2, nextSlug: "fischer-game-of-the-century", lessons: [] },
  ],
};

describe("pickLegendProgress", () => {
  it("reads the legend's row", () => {
    assert.deepEqual(m.pickLegendProgress(SUMMARY, "paul-morphy"), { done: 1, total: 1, nextSlug: null });
    assert.deepEqual(m.pickLegendProgress(SUMMARY, "bobby-fischer"), { done: 0, total: 2, nextSlug: "fischer-game-of-the-century" });
  });
  it("is null for another legend or any other shape (the pill hides)", () => {
    assert.equal(m.pickLegendProgress(SUMMARY, "garry-kasparov"), null);
    assert.equal(m.pickLegendProgress(null, "paul-morphy"), null);
    assert.equal(m.pickLegendProgress({ legends: "x" }, "paul-morphy"), null);
    assert.equal(m.pickLegendProgress({ legends: [{ legendSlug: "paul-morphy", done: 3, total: 1, nextSlug: null }] }, "paul-morphy"), null);
    assert.equal(m.pickLegendProgress({ legends: [{ legendSlug: "paul-morphy", done: 0, total: 1, nextSlug: "../x" }] }, "paul-morphy"), null);
    assert.equal(m.pickLegendProgress({ legends: [{ legendSlug: "paul-morphy", done: 0.5, total: 1, nextSlug: null }] }, "paul-morphy"), null);
  });
});

describe("targets and labels", () => {
  it("the pill", () => {
    assert.equal(m.progressPill({ done: 2, total: 5, nextSlug: null }), " · 2 of 5");
  });
  it("members resume at nextSlug, else the first lesson, opened from the legend page", () => {
    assert.equal(m.memberLessonHref("morphy-opera-game", null), "/learn/lessons/morphy-opera-game?from=legend");
    assert.equal(m.memberLessonHref("morphy-opera-game", { done: 1, total: 5, nextSlug: "morphy-anderssen" }), "/learn/lessons/morphy-anderssen?from=legend");
  });
  it("non-members get the visitor table's target with the lesson as redirect_url", () => {
    const back = encodeURIComponent("/learn/lessons/morphy-opera-game?from=legend");
    assert.equal(m.lessonsTarget("out", "morphy-opera-game", null), `${SIGN_UP_PATH}?redirect_url=${back}`);
    assert.equal(m.lessonsTarget("none", "morphy-opera-game", null), `/pricing?reason=required&redirect_url=${back}`);
    assert.equal(m.lessonsTarget("lapsed", "morphy-opera-game", null), `/pricing?reason=ended&redirect_url=${back}`);
    assert.equal(m.lessonsTarget("member", "morphy-opera-game", null), "/learn/lessons/morphy-opera-game?from=legend");
  });
  it("D8-18: living legends read Play This Position", () => {
    assert.equal(m.playAsLabel("Morphy", false), "Play as Morphy");
    assert.equal(m.playAsLabel("Kasparov", true), "Play This Position");
  });
});
