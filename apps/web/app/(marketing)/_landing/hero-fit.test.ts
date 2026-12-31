// The landing hero's first-visit layout decision (./hero-fit.ts; review round 3, brief b).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HERO_FIT_FN, HERO_FIT_SCRIPT, HERO_FIT_SLACK, HERO_MIN_BOARD_PX, heroFitMode } from "./hero-fit";

/** The text height as the decision counts it (fonts not loaded yet, the bar's estimated height). */
const g = (h: number) => h * HERO_FIT_SLACK.ratio + HERO_FIT_SLACK.px;

describe("hero fit", () => {
  it("phone: the board fits above the card only with at least 200 px; else below; else the actions come first", () => {
    const base = { layout: "phone" as const, gap: 12, figure: 45 };
    // A tall phone: text + actions ≈ 300, 640 px above the card.
    assert.equal(heroFitMode({ ...base, avail: 640, above: 300 }), "fit");
    assert.equal(heroFitMode({ ...base, avail: g(300) + 12 + HERO_MIN_BOARD_PX + 45, above: 300 }), "fit");
    assert.equal(heroFitMode({ ...base, avail: g(300) + 12 + HERO_MIN_BOARD_PX + 44, above: 300 }), "below");
    assert.equal(heroFitMode({ ...base, avail: g(300) - 1, above: 300 }), "tight", "the slack applies to the actions too");
    // A short phone at 150 % zoom: not even the text and the actions fit.
    assert.equal(heroFitMode({ ...base, avail: 220, above: 330 }), "tight");
  });

  it("iPad portrait: nothing to do when the figure fits, else the figure starts below the first screen", () => {
    assert.equal(heroFitMode({ layout: "tablet", avail: 960, above: 400, gap: 28, figure: 460 }), "none");
    assert.equal(heroFitMode({ layout: "tablet", avail: 735, above: 400, gap: 28, figure: 460 }), "below");
    // iPad landscape / a 1280 px desktop at 150 % (853×533, the stacked layout): the actions sat under the bar.
    assert.equal(heroFitMode({ layout: "tablet", avail: 305, above: 339, gap: 28, figure: 460 }), "tight");
  });

  it("wide: the centred text column must end above the bar, else the actions go first", () => {
    // 1440 at 150 % (960×600, bar 106): hero 480 tall from y 61, text column 493: centred, it ends at 548 > 494.
    assert.equal(heroFitMode({ layout: "wide", avail: 494 - 61, above: 493, gap: 0, figure: 480 }), "tight");
    // 1280 at 125 % (1024×640, bar 73): text 422 in a 519 hero ends at 531 < 567.
    assert.equal(heroFitMode({ layout: "wide", avail: 567 - 61, above: 422, gap: 0, figure: 519 }), "none");
  });

  it("the inline script is one self-invoking expression of the shared function, and parses", () => {
    assert.ok(HERO_FIT_SCRIPT.startsWith("(function m(n){") && HERO_FIT_SCRIPT.endsWith("})(0)"));
    assert.doesNotThrow(() => new Function(HERO_FIT_SCRIPT));
    assert.doesNotThrow(() => new Function(`return (${HERO_FIT_FN})`)());
    // Without a document it does nothing and never throws.
    assert.doesNotThrow(() => new Function(HERO_FIT_SCRIPT)());
  });
});
