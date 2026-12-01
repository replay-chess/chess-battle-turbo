// Slugs (phase-08 plan 8.1, 12.1).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assignLegendSlugs, assignOpeningSlugs, assignPositionSlugs, eraKeyOf, isCuid, positionSlugBase, RESERVED_SLUGS, slugify, uniqueSlug,
} from "./slug";

describe("slugify", () => {
  it("strips diacritics, maps & to and, collapses separators", () => {
    assert.equal(slugify("José Raúl Capablanca"), "jose-raul-capablanca");
    assert.equal(slugify("Duke of Brunswick & Count Isouard"), "duke-of-brunswick-and-count-isouard");
    assert.equal(slugify("  Judit Polgár  "), "judit-polgar");
    assert.equal(slugify("Queen's Gambit Declined: Orthodox Defense"), "queen-s-gambit-declined-orthodox-defense");
  });
  it("cuts at 80 characters on a - boundary", () => {
    const s = slugify("Sicilian Defense Najdorf Variation English Attack Anti English Variation With Many Extra Long Words Here");
    assert.ok(s.length <= 80);
    assert.ok(!s.endsWith("-"));
    assert.ok("sicilian-defense-najdorf-variation-english-attack-anti-english-variation-with-many-extra-long-words-here".startsWith(s));
    assert.equal(slugify("a".repeat(100)).length, 80);
  });
});

describe("assign*", () => {
  it("legends: collisions get -2 in id order; an existing slug is kept and blocks its name", () => {
    const m = assignLegendSlugs([{ id: 3n, slug: null, name: "Paul Morphy" }, { id: 1n, slug: null, name: "Paul  Morphy" }, { id: 2n, slug: "garry-kasparov", name: "Garry Kasparov" }]);
    assert.deepEqual([...m.entries()], [[1n, "paul-morphy"], [3n, "paul-morphy-2"]]);
  });
  it("reserved slugs are never produced", () => {
    for (const r of RESERVED_SLUGS) assert.notEqual(uniqueSlug(slugify(r), new Set()), r);
    assert.equal(uniqueSlug("drill", new Set()), "drill-2");
  });
  it("positions: '<white> <black> <year>', fallback to the title, collision -2, editorial slugs taken", () => {
    assert.equal(positionSlugBase({ whitePlayerName: "Garry Kasparov", blackPlayerName: "Veselin Topalov", year: 1999 }), "garry-kasparov-veselin-topalov-1999");
    assert.equal(positionSlugBase({ whitePlayerName: null, blackPlayerName: "X", year: null, title: "Lucena position" }), "lucena-position");
    assert.equal(positionSlugBase({ whitePlayerName: "Various", blackPlayerName: "Various", year: null, tournamentName: "Ruy Lopez Opening" }), "ruy-lopez-opening");
    assert.equal(positionSlugBase({ whitePlayerName: null, blackPlayerName: null, year: null }), "position");
    const m = assignPositionSlugs(
      [
        { id: 10, slug: null, whitePlayerName: "A B", blackPlayerName: "C D", year: 1900 },
        { id: 11, slug: null, whitePlayerName: "A B", blackPlayerName: "C D", year: 1900 },
      ],
      ["a-b-c-d-1900"],
    );
    assert.deepEqual([...m.values()], ["a-b-c-d-1900-2", "a-b-c-d-1900-3"]);
  });
  it("openings: fewest plies, then lowest ECO, then id owns the bare slug; others get -<eco>, then -2", () => {
    const rows = [
      { id: 5n, slug: null, name: "Italian Game", eco: "C53", moveCount: 6 },
      { id: 4n, slug: null, name: "Italian Game", eco: "C50", moveCount: 5 },
      { id: 3n, slug: null, name: "Italian Game", eco: "C51", moveCount: 5 },
      { id: 6n, slug: null, name: "Italian Game", eco: "C53", moveCount: 8 },
      { id: 7n, slug: null, name: "Sicilian Defense", eco: "B20", moveCount: 2 },
    ];
    const m = assignOpeningSlugs(rows);
    assert.deepEqual(m.get(4n), { slug: "italian-game", isMainline: true });
    assert.deepEqual(m.get(3n), { slug: "italian-game-c51", isMainline: false });
    assert.deepEqual(m.get(5n), { slug: "italian-game-c53", isMainline: false });
    assert.deepEqual(m.get(6n), { slug: "italian-game-c53-2", isMainline: false });
    assert.deepEqual(m.get(7n), { slug: "sicilian-defense", isMainline: true });
    // same moveCount and ECO → the lower id wins
    const tie = assignOpeningSlugs([{ id: 9n, slug: null, name: "X", eco: "A00", moveCount: 1 }, { id: 8n, slug: null, name: "X", eco: "A00", moveCount: 1 }]);
    assert.deepEqual(tie.get(8n), { slug: "x", isMainline: true });
    assert.deepEqual(tie.get(9n), { slug: "x-a00", isMainline: false });
    // already slugged rows are immutable and not re-assigned
    const again = assignOpeningSlugs(rows.map((r) => ({ ...r, slug: m.get(r.id)!.slug, isMainline: m.get(r.id)!.isMainline })));
    assert.equal(again.size, 0);
  });
});

describe("cuid detection and era keys", () => {
  it("isCuid follows the contracts Ref regex", () => {
    assert.equal(isCuid("cmhx1y2z3a4b5c6d7e8f9g0h"), true);
    assert.equal(isCuid("paul-morphy"), false);
    assert.equal(isCuid("c123"), false);
  });
  it("maps the six eras to four keys; unknown → null", () => {
    assert.deepEqual(
      ["Romantic Era", "Classical Era", "Hypermodern Era", "Soviet Era", "Modern Era", "Contemporary Era", "Golden Age", null].map(eraKeyOf),
      ["romantic", "classical", "classical", "soviet", "modern", "modern", null, null],
    );
  });
});
