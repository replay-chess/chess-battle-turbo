// Phase-08 plan §12.1 `lib/catalog/tags.test.ts`: tagsFor for each entity (§8.11) and dedupe.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CATALOG_TAG_RE, CATALOG_VERSION_TAG, dedupeTags, tagsFor, VOLUME_TAGS } from "./tags";

describe("tagsFor (§8.11)", () => {
  it("legend", () => {
    assert.deepEqual(tagsFor({ kind: "legend", slug: "paul-morphy" }), ["legends", "legend:paul-morphy", CATALOG_VERSION_TAG]);
  });
  it("position: its own tag, both legends, the legend counts", () => {
    assert.deepEqual(
      tagsFor({ kind: "position", slug: "kasparov-topalov-1999", whiteLegendSlug: "garry-kasparov", blackLegendSlug: "veselin-topalov" }),
      ["positions", "position:kasparov-topalov-1999", "legend:garry-kasparov", "legend:veselin-topalov", "legends", CATALOG_VERSION_TAG],
    );
  });
  it("opening: its family letter, lower-case", () => {
    assert.deepEqual(tagsFor({ kind: "opening", slug: "italian-game", eco: "C50" }), [
      "openings",
      "openings:c",
      "opening:italian-game",
      CATALOG_VERSION_TAG,
    ]);
  });
  it("lesson: its legend and the legend counts", () => {
    assert.deepEqual(tagsFor({ kind: "lesson", slug: "morphy-opera-game", legendSlug: "paul-morphy" }), [
      "lessons",
      "lesson:morphy-opera-game",
      "legend:paul-morphy",
      "legends",
      CATALOG_VERSION_TAG,
    ]);
  });
  it("an unknown slug (a legacy write before B3) keeps the collection tags only", () => {
    assert.deepEqual(tagsFor({ kind: "legend", slug: null }), ["legends", CATALOG_VERSION_TAG]);
    assert.deepEqual(tagsFor({ kind: "position", slug: null }), ["positions", "legends", CATALOG_VERSION_TAG]);
    assert.deepEqual(tagsFor({ kind: "opening", slug: "Not A Slug", eco: "X99" }), ["openings", CATALOG_VERSION_TAG]);
  });
  it("dedupes (a position whose two sides are the same legend; unions of entities)", () => {
    const t = tagsFor({ kind: "position", slug: "p", whiteLegendSlug: "a", blackLegendSlug: "a" });
    assert.equal(t.filter((x) => x === "legend:a").length, 1);
    assert.deepEqual(dedupeTags(["legends", "x"], ["x", "legends", "y"]), ["legends", "x", "y"]);
  });
  it("every tag it makes passes the INT-R grammar; every volume carries catalog-version", () => {
    const all = [
      ...tagsFor({ kind: "position", slug: "kasparov-topalov-1999", whiteLegendSlug: "garry-kasparov" }),
      ...tagsFor({ kind: "opening", slug: "italian-game-c53", eco: "C53" }),
      ...tagsFor({ kind: "lesson", slug: "morphy-opera-game", legendSlug: "paul-morphy" }),
    ];
    for (const tag of all) assert.match(tag, CATALOG_TAG_RE, tag);
    for (const tags of [VOLUME_TAGS.legends, VOLUME_TAGS.positions, VOLUME_TAGS.openings("c"), VOLUME_TAGS.lessons, VOLUME_TAGS.openingSlugIndex]) {
      assert.ok(tags.includes(CATALOG_VERSION_TAG));
    }
    assert.deepEqual(VOLUME_TAGS.openings("e"), ["openings", "openings:e", CATALOG_VERSION_TAG]);
  });
});
