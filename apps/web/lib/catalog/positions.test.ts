// Legend positions (phase-08 plan §8.3, §7.2 CAT-4/CAT-5): DTOs, the practice set, "Next position", collections.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { POSITION_ARTICLES } from "@/lib/blog-related";
import {
  legendPositions,
  nextInSet,
  positionLabel,
  positionsForCollection,
  practiceSet,
  toPositionCard,
  toPositionDetail,
  type PositionVolumeRow,
} from "./positions";

const KASPAROV = { slug: "garry-kasparov", name: "Garry Kasparov", living: true };
const MORPHY = { slug: "paul-morphy", name: "Paul Morphy", living: false };

function pos(over: Partial<PositionVolumeRow> & Pick<PositionVolumeRow, "id" | "slug">): PositionVolumeRow {
  return {
    ref: "cmvy5lged0001slshphrgntv9",
    white: "Garry Kasparov",
    black: "Veselin Topalov",
    event: "Wijk aan Zee",
    year: 1999,
    eventDate: null,
    fen: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24",
    sideToMove: "w",
    heroSide: "w",
    themes: ["sacrifice"],
    blurb: null,
    tc: { initialSeconds: 300, incrementSeconds: 3 },
    availableFrom: null,
    title: null,
    round: null,
    ecoCode: null,
    openingName: null,
    whiteLegend: KASPAROV,
    blackLegend: null,
    prefixSans: "",
    startPly: 46,
    hasExplanation: false,
    practiceOrder: null,
    verified: true,
    featured: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

// The launch order (KT 1, BF 2, AK 3, TS 4, Opera 5), stored out of order, plus a legend-detail position.
const ROWS = [
  pos({ id: "5", slug: "opera-game", practiceOrder: 5, whiteLegend: MORPHY, themes: ["attack"], white: "Paul Morphy", black: "Duke Karl", year: 1858 }),
  pos({ id: "1", slug: "kasparov-topalov-1999", practiceOrder: 1 }),
  pos({ id: "3", slug: "anderssen-kieseritzky-1851", practiceOrder: 3, whiteLegend: null, themes: ["attack"] }),
  pos({ id: "2", slug: "byrne-fischer-1956", practiceOrder: 2, heroSide: "b", whiteLegend: null }),
  pos({ id: "4", slug: "topalov-shirov-1998", practiceOrder: 4, themes: ["endgame"], whiteLegend: null }),
  pos({ id: "9", slug: "morphy-brunswick-1858", practiceOrder: null, whiteLegend: MORPHY, white: "Paul Morphy", eventDate: "1858-11-02T00:00:00.000Z" }),
  pos({ id: "8", slug: "unverified", practiceOrder: 6, verified: false }),
];
const NOW = new Date("2026-11-18T12:00:00.000Z");

describe("DTOs", () => {
  it("label: 'Kasparov vs Topalov, Wijk aan Zee 1999. White to move.'", () => {
    assert.equal(positionLabel(ROWS[1]!), "Kasparov vs Topalov, Wijk aan Zee 1999. White to move.");
    assert.equal(positionLabel({ white: "A B", black: "C D", event: "Paris 1858", year: 1858, sideToMove: "b" }), "B vs D, Paris 1858. Black to move.");
  });
  it("cards and details carry no spoiler key, whatever the row holds", () => {
    const leaky = { ...ROWS[1]!, legendMoveUci: "d1d4", legendMoveSan: "Rxd4", legendMateMove: 44, pgn: "1. e4" } as PositionVolumeRow;
    for (const dto of [toPositionCard(leaky), toPositionDetail(leaky)]) {
      for (const key of ["legendMoveUci", "legendMoveSan", "legendMateMove", "pgn"]) assert.ok(!(key in dto), key);
      assert.ok(!JSON.stringify(dto).includes("d1d4"));
    }
    assert.deepEqual(toPositionDetail(ROWS[1]!).legendRefs, { white: KASPAROV, black: null });
  });
  it("native 09 N5/N6: the heading is the row's title, else the names; the articles are the page's", () => {
    assert.equal(toPositionCard(ROWS[1]!).title, "Garry Kasparov vs Veselin Topalov");
    assert.equal(toPositionCard({ ...ROWS[1]!, title: "  " }).title, "Garry Kasparov vs Veselin Topalov");
    assert.equal(toPositionCard({ ...ROWS[1]!, title: "Kasparov's Immortal" }).title, "Kasparov's Immortal");
    assert.equal(toPositionCard({ ...ROWS[1]!, white: "W".repeat(60), black: "B".repeat(60) }).title.length, 80);
    const [slug, articles] = Object.entries(POSITION_ARTICLES)[0]!;
    assert.deepEqual(toPositionDetail({ ...ROWS[1]!, slug }).articles, articles);
    assert.deepEqual(toPositionDetail({ ...ROWS[1]!, slug: "no-article" }).articles, []);
  });
});

describe("practice set and next (§8.3)", () => {
  it("order KT, BF, AK, TS, Opera; unverified excluded", () => {
    assert.deepEqual(practiceSet(ROWS).map((p) => p.slug), [
      "kasparov-topalov-1999",
      "byrne-fischer-1956",
      "anderssen-kieseritzky-1851",
      "topalov-shirov-1998",
      "opera-game",
    ]);
  });
  it("next wraps around; a single available item → null", () => {
    assert.equal(nextInSet(ROWS, "kasparov-topalov-1999", NOW)?.slug, "byrne-fischer-1956");
    assert.equal(nextInSet(ROWS, "opera-game", NOW)?.slug, "kasparov-topalov-1999");
    const one = [pos({ id: "1", slug: "only", practiceOrder: 1 })];
    assert.equal(nextInSet(one, "only", NOW), null);
  });
  it("a legend-detail position uses its legend's own set", () => {
    assert.deepEqual(legendPositions(ROWS, "paul-morphy").map((p) => p.slug), ["opera-game", "morphy-brunswick-1858"]);
    assert.equal(nextInSet(ROWS, "morphy-brunswick-1858", NOW)?.slug, "opera-game");
  });
});

describe("CAT-5 collections", () => {
  const legends = new Set(["garry-kasparov", "paul-morphy"]);
  it("legend-practice: the five, theme counts, no hint", () => {
    const r = positionsForCollection(ROWS, "legend-practice", { now: NOW, knownLegendSlugs: legends })!;
    assert.equal(r.items.length, 5);
    assert.deepEqual(r.themes, [
      { key: "attack", count: 2 },
      { key: "sacrifice", count: 2 },
      { key: "endgame", count: 1 },
    ]);
    assert.equal(r.hint, null);
    assert.equal(r.hasUpcoming, false);
  });
  it("a future availableFrom is excluded at now and produces the hint; included once it has passed", () => {
    const rows = [...ROWS, pos({ id: "10", slug: "future", practiceOrder: 7, whiteLegend: MORPHY, availableFrom: "2026-12-05T00:00:00.000Z" })];
    const before = positionsForCollection(rows, "legend-practice", { now: NOW, knownLegendSlugs: legends })!;
    assert.ok(!before.items.some((p) => p.slug === "future"));
    assert.equal(before.hint, "Morphy positions arrive in December");
    assert.equal(before.hasUpcoming, true);
    const after = positionsForCollection(rows, "legend-practice", { now: new Date("2026-12-06T00:00:00Z"), knownLegendSlugs: legends })!;
    assert.ok(after.items.some((p) => p.slug === "future"));
    assert.equal(after.hint, null);
  });
  it("theme and q filters", () => {
    const attack = positionsForCollection(ROWS, "legend-practice", { now: NOW, theme: "attack", knownLegendSlugs: legends })!;
    assert.deepEqual(attack.items.map((p) => p.slug), ["anderssen-kieseritzky-1851", "opera-game"]);
    const q = positionsForCollection(ROWS, "legend-practice", { now: NOW, q: "morphy 1858", knownLegendSlugs: legends })!;
    assert.deepEqual(q.items.map((p) => p.slug), ["opera-game"]);
  });
  it("legend:<slug> uses the legend's set; an unknown legend → null (404)", () => {
    const r = positionsForCollection(ROWS, "legend:paul-morphy", { now: NOW, knownLegendSlugs: legends })!;
    assert.deepEqual(r.items.map((p) => p.slug), ["opera-game", "morphy-brunswick-1858"]);
    assert.equal(positionsForCollection(ROWS, "legend:bobby-fischer", { now: NOW, knownLegendSlugs: legends }), null);
  });
  it("featured: verified featured positions, newest first", () => {
    const rows = [
      pos({ id: "1", slug: "old", featured: true, createdAt: "2026-01-01T00:00:00.000Z" }),
      pos({ id: "2", slug: "new", featured: true, createdAt: "2026-06-01T00:00:00.000Z" }),
      pos({ id: "3", slug: "plain" }),
      pos({ id: "4", slug: "unverified", featured: true, verified: false }),
    ];
    assert.deepEqual(positionsForCollection(rows, "featured", { now: NOW, knownLegendSlugs: legends })!.items.map((p) => p.slug), ["new", "old"]);
  });
});
