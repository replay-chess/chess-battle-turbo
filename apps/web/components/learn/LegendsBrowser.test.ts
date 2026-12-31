// LegendsBrowser's pure parts (phase-08 plan S5, §8.2): search + era filter, the URL state, the counts, the empty-state
// rule line and the grid's roving tabindex. Fixture: the six seeded legends' card fields, plus Judit Polgár for the
// accent-insensitive search case of the plan.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";

(globalThis as unknown as { React: typeof React }).React = React;
const m = await import("./LegendsBrowser");

const CARDS = [
  { name: "Adolf Anderssen", eraKey: "romantic" as const },
  { name: "Paul Morphy", eraKey: "romantic" as const },
  { name: "Bobby Fischer", eraKey: "modern" as const },
  { name: "Garry Kasparov", eraKey: "modern" as const },
  { name: "Alexei Shirov", eraKey: "modern" as const },
  { name: "Veselin Topalov", eraKey: "modern" as const },
  { name: "Judit Polgár", eraKey: "modern" as const },
];
const names = (xs: { name: string }[]) => xs.map((x) => x.name);

describe("filterLegends", () => {
  it("searches name-token prefixes, accent-insensitive", () => {
    assert.deepEqual(names(m.filterLegends(CARDS, { q: "morphy", era: null })), ["Paul Morphy"]);
    assert.deepEqual(names(m.filterLegends(CARDS, { q: "polgar", era: null })), ["Judit Polgár"]);
    assert.deepEqual(names(m.filterLegends(CARDS, { q: "j pol", era: null })), ["Judit Polgár"]);
    assert.deepEqual(names(m.filterLegends(CARDS, { q: "Nimzowitsch", era: null })), []);
  });
  it("filters by era, combined with the search", () => {
    assert.deepEqual(names(m.filterLegends(CARDS, { q: "", era: "romantic" })), ["Adolf Anderssen", "Paul Morphy"]);
    assert.deepEqual(names(m.filterLegends(CARDS, { q: "a", era: "modern" })), ["Alexei Shirov"]);
    assert.equal(m.filterLegends(CARDS, { q: "", era: "soviet" }).length, 0);
  });
});

describe("URL state", () => {
  it("parses ?q= and ?era=", () => {
    assert.deepEqual(m.parseLegendsParams("?q=morphy&era=romantic"), { q: "morphy", era: "romantic" });
    assert.deepEqual(m.parseLegendsParams("?era=victorian"), { q: "", era: null });
    assert.equal(m.parseLegendsParams(`?q=${"x".repeat(80)}`).q.length, 64);
  });
  it("writes them back and drops empty ones", () => {
    assert.equal(m.legendsSearch("", { q: "morphy", era: null }), "?q=morphy");
    assert.equal(m.legendsSearch("?q=morphy", { q: " ", era: "modern" }), "?era=modern");
    assert.equal(m.legendsSearch("?q=a&era=modern", { q: "", era: null }), "");
  });
});

describe("labels", () => {
  it("counts", () => {
    assert.equal(m.legendCountLabel(1), "1 legend");
    assert.equal(m.legendCountLabel(6), "6 legends");
  });
  it("the D8-15 rule line follows the threshold", () => {
    assert.equal(m.emptyRuleLine(8), "We add legends with at least 8 annotated positions. Try another name or clear the filter.");
    assert.equal(m.emptyRuleLine(1), "We add legends with at least 1 annotated position. Try another name or clear the filter.");
  });
});

describe("gridMove (roving tabindex)", () => {
  it("moves by one across and by a row down/up, clamped", () => {
    assert.equal(m.gridMove(0, "ArrowRight", 4, 6), 1);
    assert.equal(m.gridMove(0, "ArrowLeft", 4, 6), 0);
    assert.equal(m.gridMove(1, "ArrowDown", 4, 6), 5);
    assert.equal(m.gridMove(3, "ArrowDown", 4, 6), 5);
    assert.equal(m.gridMove(5, "ArrowUp", 4, 6), 1);
    assert.equal(m.gridMove(2, "Home", 4, 6), 0);
    assert.equal(m.gridMove(2, "End", 4, 6), 5);
  });
  it("ignores other keys and empty grids; one column steps by one", () => {
    assert.equal(m.gridMove(0, "Enter", 4, 6), null);
    assert.equal(m.gridMove(0, "ArrowDown", 4, 0), null);
    assert.equal(m.gridMove(2, "ArrowDown", 1, 6), 3);
  });
});
