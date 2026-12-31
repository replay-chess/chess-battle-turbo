// The legend pages' pure view helpers (phase-08 plan S1, S2, S5, S6, S12, §9.3): the build-time fallback rule, the
// titles and lines, the guide's eras and path, the time-control class and the JSON-LD documents. Fixture: the seeded
// legend and practice-position rows (packages/db/prisma/fixtures/design-legend-positions.ts) and the Opera lesson.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as v from "./catalogue-view";

describe("fallBackAtBuild", () => {
  const missing = { code: "P2010", meta: { code: "42P01" }, message: 'Raw query failed. Code: `42P01`. Message: `relation "legends" does not exist`' };
  it("falls back only at build time on a database without catalogue tables", () => {
    assert.equal(v.fallBackAtBuild(missing, { NEXT_PHASE: "phase-production-build", DATABASE_URL: "postgresql://x" }), true);
    assert.equal(v.fallBackAtBuild({ message: 'relation "chess_positions" does not exist' }, { NEXT_PHASE: "phase-production-build", DATABASE_URL: "x" }), true);
    assert.equal(v.fallBackAtBuild(new Error("boom"), { NEXT_PHASE: "phase-production-build" }), true, "no DATABASE_URL at all");
  });
  it("never hides a real failure: a runtime error, or a connection error at build", () => {
    assert.equal(v.fallBackAtBuild(missing, { NEXT_PHASE: "phase-production-server", DATABASE_URL: "x" }), false);
    assert.equal(v.fallBackAtBuild(new Error("connect ECONNREFUSED"), { NEXT_PHASE: "phase-production-build", DATABASE_URL: "x" }), false);
    assert.equal(v.isMissingCatalogue(null, { DATABASE_URL: "x" }), false);
  });
});

describe("names and lines", () => {
  it("short names and move numbers", () => {
    assert.equal(v.shortName("Garry Kasparov"), "Kasparov");
    assert.equal(v.shortName("D. Byrne"), "Byrne");
    assert.equal(v.moveNumberOf("rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10"), 10);
    assert.equal(v.moveNumberOf("8/8/8/8/8/8/8/K6k w"), 1);
  });
  it("S6 row titles take the opponent from the title, else the opponent's name", () => {
    const opera = { white: "Paul Morphy", black: "Duke Karl of Brunswick and Count Isouard", heroSide: "w" as const, fen: "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10", title: "Morphy vs Brunswick & Isouard" };
    assert.equal(v.positionRowTitle(opera, "Paul Morphy"), "vs Brunswick & Isouard, move 10");
    const pm = { white: "Paulsen", black: "Paul Morphy", heroSide: "b" as const, fen: "8/8/8/8/8/8/8/K6k b - - 0 17", title: "Paulsen vs Morphy" };
    assert.equal(v.positionRowTitle(pm, "Paul Morphy"), "vs Paulsen, move 17");
    assert.equal(v.positionRowTitle({ ...pm, title: null }, "Paul Morphy"), "vs Paulsen, move 17");
  });
  it("lesson and event lines", () => {
    assert.equal(
      v.lessonSubLine({ whiteName: "Paul Morphy", blackName: "Duke Karl of Brunswick and Count Isouard", event: "Paris Opera", year: 1858 }),
      "Morphy vs Duke Karl of Brunswick and Count Isouard · Paris Opera 1858",
    );
    assert.equal(v.lessonSubLine({ whiteName: "A B", blackName: "C", event: "Paris 1858", year: 1858 }), "B vs C · Paris 1858");
    assert.equal(v.eventLine({ event: "Wijk aan Zee", year: 1999, round: "Round 4" }), "Wijk aan Zee · 1999 · Round 4");
    assert.equal(v.eventLine({ event: null, year: 1857 }), "1857");
  });
  it("time-control class and clock (5+3 Blitz, 10+0 Rapid, 3+2 Blitz)", () => {
    assert.equal(v.tcClass({ initialSeconds: 300, incrementSeconds: 3 }), "Blitz");
    assert.equal(v.tcClass({ initialSeconds: 600, incrementSeconds: 0 }), "Rapid");
    assert.equal(v.tcClass({ initialSeconds: 180, incrementSeconds: 2 }), "Blitz");
    assert.equal(v.tcClass({ initialSeconds: 60, incrementSeconds: 0 }), "Bullet");
    assert.equal(v.tcClass({ initialSeconds: 1800, incrementSeconds: 0 }), "Classical");
    assert.equal(v.clockLabel(300), "5:00");
  });
});

describe("S12 guide", () => {
  const cards = [
    { name: "Adolf Anderssen", eraKey: "romantic" as const },
    { name: "Paul Morphy", eraKey: "romantic" as const },
    { name: "Bobby Fischer", eraKey: "modern" as const },
    { name: "Garry Kasparov", eraKey: "modern" as const },
  ];
  it("groups the visible legends by era, every era kept", () => {
    const g = v.eraGroups(cards);
    assert.deepEqual(g.map((e) => e.key), ["romantic", "classical", "soviet", "modern"]);
    assert.deepEqual(g[0]!.names, ["Anderssen", "Morphy"]);
    assert.deepEqual(g[1]!.names, []);
    assert.deepEqual(g[3]!.names, ["Fischer", "Kasparov"]);
  });
  it("the path: published lessons with a pathOrder, in order, at most five", () => {
    const lessons = [
      { slug: "c", pathOrder: 3 },
      { slug: "x", pathOrder: null },
      { slug: "a", pathOrder: 1 },
      ...[4, 5, 6, 7].map((n) => ({ slug: `l${n}`, pathOrder: n })),
    ];
    assert.deepEqual(v.pathLessons(lessons).map((l) => l.slug), ["a", "c", "l4", "l5", "l6"]);
    assert.equal(v.pathHeading(5), "Start with these five games");
    assert.equal(v.pathHeading(1), "Start with this game");
    assert.equal(v.pathHeading(3), "Start with these three games");
  });
});

describe("JSON-LD", () => {
  it("S6 Person with a Wikipedia sameAs, S2 CreativeWork about both players", () => {
    const p = v.legendJsonLd({ slug: "paul-morphy", name: "Paul Morphy", description: "American prodigy.", birthYear: 1837, deathYear: 1884, nationality: "American", image: null });
    assert.equal(p["@type"], "Person");
    assert.equal(p.url, "https://www.playchess.tech/legends/paul-morphy");
    assert.deepEqual(p.sameAs, ["https://en.wikipedia.org/wiki/Paul_Morphy"]);
    assert.equal(p.birthDate, "1837");
    const c = v.positionJsonLd({ slug: "kasparov-topalov-1999", white: "Garry Kasparov", black: "Veselin Topalov", event: "Wijk aan Zee", year: 1999, blurb: null, label: "Kasparov vs Topalov, Wijk aan Zee 1999. White to move." });
    assert.equal(c["@type"], "CreativeWork");
    assert.equal(c.dateCreated, "1999");
    assert.equal(c.about.length, 2);
  });
  it("breadcrumbs and collections carry absolute URLs", () => {
    const b = v.breadcrumbJsonLd([{ name: "Home", path: "/" }, { name: "Legends", path: "/legends" }]);
    assert.equal(b.itemListElement[1]!.item, "https://www.playchess.tech/legends");
    const col = v.collectionJsonLd({ name: "Legends", description: "d", path: "/legends", items: [{ name: "Paul Morphy", path: "/legends/paul-morphy" }] });
    assert.equal(col.mainEntity.numberOfItems, 1);
    assert.equal(col.mainEntity.itemListElement[0]!.url, "https://www.playchess.tech/legends/paul-morphy");
  });
});
