// The legend positions islands' pure parts (phase-08 plan S1 PositionsBrowser, D8-17: availability, the theme chips
// and filter, the URL state, the selection and its keyboard steps; S2 PositionPreview, D8-18: the preview player bars,
// the clock, the living-legend CTA label, the blurb's last line). Fixture: the practice positions as the seeds write
// them (FX/learn/positions.json, packages/db/prisma/fixtures/design-legend-positions.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as m from "./positions-view";

type Card = { slug: string; themes: string[]; availableFrom: string | null; event: string | null; year: number | null };
const SET: Card[] = [
  { slug: "kasparov-topalov-1999", themes: ["sacrifice"], availableFrom: null, event: "Wijk aan Zee", year: 1999 },
  { slug: "byrne-fischer-1956", themes: ["sacrifice"], availableFrom: null, event: "Rosenwald Memorial, New York", year: 1956 },
  { slug: "anderssen-kieseritzky-1851", themes: ["attack"], availableFrom: null, event: "London", year: 1851 },
  { slug: "topalov-shirov-1998", themes: ["endgame"], availableFrom: "2026-11-18T10:02:00.000Z", event: "Linares", year: 1998 },
  { slug: "opera-game", themes: ["attack"], availableFrom: null, event: "Paris Opera", year: 1858 },
];
const NOW = Date.parse("2026-11-18T10:00:00.000Z");

describe("availability (D8-17)", () => {
  it("is open without a date and from the instant on", () => {
    assert.equal(m.isAvailable({ availableFrom: null }, NOW), true);
    assert.equal(m.isAvailable({ availableFrom: "2026-11-18T10:02:00.000Z" }, NOW), false);
    assert.equal(m.isAvailable({ availableFrom: "2026-11-18T10:02:00.000Z" }, NOW + 120_000), true);
  });
  it("hides an upcoming item until its time, then shows it", () => {
    assert.deepEqual(m.visibleItems(SET, [], NOW).map((s) => s.slug).includes("topalov-shirov-1998"), false);
    assert.equal(m.visibleItems(SET, [], NOW + 2 * 60_000).length, 5);
  });
});

describe("theme filter", () => {
  it("lists the set's themes, most common first", () => {
    assert.deepEqual(m.themeChips(SET), [
      { key: "attack", count: 2 },
      { key: "sacrifice", count: 2 },
      { key: "endgame", count: 1 },
    ]);
  });
  it("keeps items carrying any chosen theme", () => {
    assert.deepEqual(
      m.visibleItems(SET, ["attack"], NOW).map((s) => s.slug),
      ["anderssen-kieseritzky-1851", "opera-game"],
    );
    assert.equal(m.visibleItems(SET, ["attack", "sacrifice"], NOW).length, 4);
    assert.equal(m.visibleItems(SET, ["endgame"], NOW).length, 0, "the only endgame item is upcoming → filter_empty");
  });
});

describe("URL state", () => {
  it("parses ?p= and ?t=, dropping malformed values", () => {
    assert.deepEqual(m.parseBrowserParams("?p=opera-game&t=attack,sacrifice"), { slug: "opera-game", themes: ["attack", "sacrifice"] });
    assert.deepEqual(m.parseBrowserParams("?p=Not%20A%20Slug&t=x,<b>,attack,attack"), { slug: null, themes: ["attack"] });
    assert.deepEqual(m.parseBrowserParams(""), { slug: null, themes: [] });
  });
  it("writes them back, keeping other parameters, with readable commas", () => {
    assert.equal(m.browserSearch("?utm_source=x", { slug: "opera-game", themes: ["attack", "endgame"] }), "?utm_source=x&p=opera-game&t=attack,endgame");
    assert.equal(m.browserSearch("?p=opera-game&t=attack", { slug: null, themes: [] }), "");
  });
});

describe("selection", () => {
  const visible = m.visibleItems(SET, [], NOW);
  it("keeps a shown request, else the first shown item", () => {
    assert.equal(m.resolveSelection(visible, "opera-game"), "opera-game");
    assert.equal(m.resolveSelection(visible, "topalov-shirov-1998"), "kasparov-topalov-1999", "an upcoming item cannot be selected");
    assert.equal(m.resolveSelection([], "opera-game"), null);
  });
  it("steps with ↑/↓ and jumps with Home/End, clamped", () => {
    assert.equal(m.stepSelection(visible, "kasparov-topalov-1999", 1), "byrne-fischer-1956");
    assert.equal(m.stepSelection(visible, "kasparov-topalov-1999", -1), "kasparov-topalov-1999");
    assert.equal(m.stepSelection(visible, "byrne-fischer-1956", Infinity), "opera-game");
    assert.equal(m.stepSelection(visible, "opera-game", -Infinity), "kasparov-topalov-1999");
    assert.equal(m.stepSelection(visible, "opera-game", 1), "opera-game");
    assert.equal(m.stepSelection([], null, 1), null);
  });
});

describe("labels", () => {
  it("counts and the board's meta line", () => {
    assert.equal(m.countLabel(1), "1 position");
    assert.equal(m.countLabel(5), "5 positions");
    assert.equal(m.metaLine(SET[0]!), "Wijk aan Zee · 1999");
    assert.equal(m.metaLine({ event: null, year: null }), "");
  });
});

const KT = { white: "Garry Kasparov", black: "Veselin Topalov", heroSide: "w" as const, tc: { initialSeconds: 300, incrementSeconds: 3 } };
const BF = { white: "Donald Byrne", black: "Bobby Fischer", heroSide: "b" as const, tc: { initialSeconds: 300, incrementSeconds: 3 } };

describe("previewBars", () => {
  it("puts the engine on top and the visitor at the hero side", () => {
    assert.deepEqual(m.previewBars(KT, "w"), {
      top: { who: "engine", side: "b", as: "Topalov", clock: "5:00" },
      bottom: { who: "you", side: "w", as: "Kasparov", clock: "5:00" },
    });
    assert.deepEqual(m.previewBars(BF, "b").bottom, { who: "you", side: "b", as: "Fischer", clock: "5:00" });
  });
  it("swaps the bars when the board is flipped", () => {
    const flipped = m.previewBars(KT, "b");
    assert.equal(flipped.top.who, "you");
    assert.equal(flipped.bottom.who, "engine");
  });
});

describe("labels", () => {
  it("clock", () => {
    assert.equal(m.previewClock(300), "5:00");
    assert.equal(m.previewClock(600), "10:00");
    assert.equal(m.previewClock(185), "3:05");
  });
  it("D8-18: a living hero reads Play This Position", () => {
    assert.equal(m.memberPlayLabel(true), "Play This Position");
    assert.equal(m.memberPlayLabel(false), "Play vs Bot");
  });
  it("the blurb's last line", () => {
    assert.equal(m.youPlayLine("w"), "You play White from here.");
    assert.equal(m.youPlayLine("b"), "You play Black from here.");
  });
});
