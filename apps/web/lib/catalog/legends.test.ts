// Phase-08 plan §12.1 `lib/catalog/legends.test.ts` (§8.2, D8-15, D8-18).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eraKeyOf } from "./slug";
import {
  eraChips,
  initialsOf,
  isLiving,
  isVisibleLegend,
  legendCards,
  legendMinPositions,
  portraitOf,
  searchLegends,
  toLegendCard,
  yearsLabel,
  type LegendVolumeRow,
} from "./legends";

const MEDIA = "https://media.playchess.tech";

function row(over: Partial<LegendVolumeRow> & Pick<LegendVolumeRow, "slug" | "name">): LegendVolumeRow {
  return {
    ref: "cmvy5lged0001slshphrgntv9",
    era: "Modern Era",
    eraKey: "modern",
    styleTag: null,
    birthPlace: null,
    bio: null,
    themes: [],
    birthYear: 1900,
    deathYear: 1990,
    nationality: null,
    peakRating: null,
    shortDescription: null,
    playingStyle: null,
    profilePhotoUrl: null,
    portraitLicence: null,
    portraitCredit: null,
    positionsCount: 0,
    playableCount: over.playSlug ? 1 : 0,
    lessonsCount: 0,
    playSlug: null,
    ...over,
  };
}

describe("visibility (D8-15)", () => {
  it("LEGEND_MIN_POSITIONS: 8 in production, 1 elsewhere, the env wins", () => {
    assert.equal(legendMinPositions({ NEXT_PUBLIC_APP_ENV: "production" }), 8);
    assert.equal(legendMinPositions({ NEXT_PUBLIC_APP_ENV: "dev" }), 1);
    assert.equal(legendMinPositions({}), 1);
    assert.equal(legendMinPositions({ NEXT_PUBLIC_APP_ENV: "production", LEGEND_MIN_POSITIONS: "1" }), 1);
    // An empty or blank value is unset (Number("") is 0, which would list every legend).
    assert.equal(legendMinPositions({ NEXT_PUBLIC_APP_ENV: "production", LEGEND_MIN_POSITIONS: "" }), 8);
    assert.equal(legendMinPositions({ NEXT_PUBLIC_APP_ENV: "production", LEGEND_MIN_POSITIONS: "  " }), 8);
    assert.equal(legendMinPositions({ NEXT_PUBLIC_APP_ENV: "dev", LEGEND_MIN_POSITIONS: "x" }), 1);
    assert.equal(legendMinPositions({ NEXT_PUBLIC_APP_ENV: "production", LEGEND_MIN_POSITIONS: "0" }), 0);
    assert.equal(legendMinPositions({ LEGEND_MIN_POSITIONS: "nope" }), 1);
  });
  it("positions ≥ min, or a lesson (a lessons-only legend is visible)", () => {
    assert.equal(isVisibleLegend({ positionsCount: 7, lessonsCount: 0 }, 8), false);
    assert.equal(isVisibleLegend({ positionsCount: 8, lessonsCount: 0 }, 8), true);
    assert.equal(isVisibleLegend({ positionsCount: 0, lessonsCount: 1 }, 8), true);
    assert.equal(isVisibleLegend({ positionsCount: 1, lessonsCount: 0 }, 1), true);
    assert.equal(isVisibleLegend({ positionsCount: 0, lessonsCount: 0 }, 1), false);
  });
});

describe("labels", () => {
  it("the 6 → 4 era map (B3), unknown → null", () => {
    assert.equal(eraKeyOf("Romantic Era"), "romantic");
    assert.equal(eraKeyOf("Classical Era"), "classical");
    assert.equal(eraKeyOf("Hypermodern Era"), "classical");
    assert.equal(eraKeyOf("Soviet Era"), "soviet");
    assert.equal(eraKeyOf("Modern Era"), "modern");
    assert.equal(eraKeyOf("Contemporary Era"), "modern");
    assert.equal(eraKeyOf("Bronze Age"), null);
  });
  it("years: dead, alive, unknown", () => {
    assert.equal(yearsLabel(1837, 1884), "1837–1884");
    assert.equal(yearsLabel(1963, null), "born 1963");
    assert.equal(yearsLabel(null, null), "");
  });
  it("living: no death year and born after 1900", () => {
    assert.equal(isLiving(1963, null), true);
    assert.equal(isLiving(1837, 1884), false);
    assert.equal(isLiving(1850, null), false);
    assert.equal(isLiving(null, null), false);
  });
  it("initials", () => {
    assert.equal(initialsOf("Paul Morphy"), "PM");
    assert.equal(initialsOf("Judit Polgár"), "JP");
    assert.equal(initialsOf("José Raúl Capablanca"), "JC");
    assert.equal(initialsOf("Morphy"), "M");
  });
  it("a portrait only with a licence, a credit and the media host (else initials)", () => {
    const ok = { profilePhotoUrl: `${MEDIA}/legends/paul-morphy/portrait-ab12cd34-256.webp`, portraitLicence: "PD", portraitCredit: "Wikimedia Commons" };
    assert.deepEqual(portraitOf(ok, MEDIA), {
      url96: `${MEDIA}/legends/paul-morphy/portrait-ab12cd34-96.webp`,
      url256: ok.profilePhotoUrl,
      credit: "Wikimedia Commons",
    });
    assert.equal(portraitOf({ ...ok, portraitLicence: null }, MEDIA), null);
    assert.equal(portraitOf({ ...ok, portraitCredit: "" }, MEDIA), null);
    assert.equal(portraitOf({ ...ok, profilePhotoUrl: "https://upload.wikimedia.org/x-256.webp" }, MEDIA), null);
    assert.equal(portraitOf({ ...ok, profilePhotoUrl: "http://media.playchess.tech/legends/x/portrait-1-256.webp" }, MEDIA), null);
    assert.equal(portraitOf(ok, undefined), null);
  });
  it("P12: an admin-uploaded portrait (one 512 px file under legends/<ref>/) serves both sizes", () => {
    const url = `${MEDIA}/legends/c4cde72db6ddcdd0686c7aa9e/3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e.jpg`;
    const row = { profilePhotoUrl: url, portraitLicence: "public_domain", portraitCredit: "Public domain · commons.wikimedia.org" };
    assert.deepEqual(portraitOf(row, MEDIA), { url96: url, url256: url, credit: row.portraitCredit });
    assert.equal(portraitOf({ ...row, profilePhotoUrl: `${MEDIA}/legends/c4cde72db6ddcdd0686c7aa9e/not-a-uuid.jpg` }, MEDIA), null);
    assert.equal(portraitOf({ ...row, profilePhotoUrl: `${MEDIA}/avatars/c4cde72db6ddcdd0686c7aa9e/3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e.jpg` }, MEDIA), null);
    assert.equal(portraitOf({ ...row, portraitLicence: null }, MEDIA), null);
  });
  it("P12: plain http only on the same origin as an http loopback media base (the local S3 fake)", () => {
    const local = "http://127.0.0.1:5223/_media";
    const url = `${local}/legends/c4cde72db6ddcdd0686c7aa9e/3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e.jpg`;
    const row = { profilePhotoUrl: url, portraitLicence: "public_domain", portraitCredit: "Public domain · commons.wikimedia.org" };
    assert.deepEqual(portraitOf(row, local), { url96: url, url256: url, credit: row.portraitCredit });
    assert.equal(portraitOf({ ...row, profilePhotoUrl: url.replace("5223", "5224") }, local), null, "another port");
    assert.equal(portraitOf({ ...row, profilePhotoUrl: url.replace("http://127.0.0.1:5223/_media", "http://media.playchess.tech") }, "http://media.playchess.tech"), null, "http off loopback");
    assert.equal(portraitOf({ ...row, profilePhotoUrl: url.replace("_media/", "_media/../avatars/") }, local), null);
  });
});

describe("legendCards (CAT-1, S5)", () => {
  const rows = [
    row({ slug: "garry-kasparov", name: "Garry Kasparov", birthYear: 1963, deathYear: null, positionsCount: 2, playableCount: 1, playSlug: "kasparov-topalov-1999" }),
    row({ slug: "paul-morphy", name: "Paul Morphy", eraKey: "romantic", birthYear: 1837, deathYear: 1884, positionsCount: 1, lessonsCount: 1 }),
    row({ slug: "adolf-anderssen", name: "Adolf Anderssen", eraKey: "romantic", birthYear: 1818, deathYear: 1879, positionsCount: 1 }),
    row({ slug: "no-era", name: "Nobody Known", eraKey: null, positionsCount: 3 }),
    row({ slug: "hidden-legend", name: "Hidden Legend", positionsCount: 0 }),
  ];
  it("visible legends only, in era order then name, with the card fields", () => {
    const cards = legendCards(rows, { minPositions: 1, mediaUrl: MEDIA });
    assert.deepEqual(cards.map((c) => c.slug), ["adolf-anderssen", "paul-morphy", "garry-kasparov", "no-era"]);
    const kasparov = cards.find((c) => c.slug === "garry-kasparov")!;
    assert.deepEqual(kasparov, {
      slug: "garry-kasparov",
      ref: "cmvy5lged0001slshphrgntv9",
      name: "Garry Kasparov",
      initials: "GK",
      years: "born 1963",
      living: true,
      eraKey: "modern",
      style: null,
      portrait: null,
      // the playable count (hero side), not the 2 positions he played either side
      positionsCount: 1,
      lessonsCount: 0,
      playSlug: "kasparov-topalov-1999",
    });
  });
  it("min 8 (production): only the lessons-only legend remains", () => {
    assert.deepEqual(legendCards(rows, { minPositions: 8, mediaUrl: MEDIA }).map((c) => c.slug), ["paul-morphy"]);
  });
  it("era chips hide eras with no legend", () => {
    const cards = legendCards(rows, { minPositions: 1, mediaUrl: MEDIA });
    assert.deepEqual(eraChips(cards), [
      { key: "romantic", count: 2 },
      { key: "modern", count: 1 },
    ]);
  });
});

describe("searchLegends: accent-insensitive token prefixes", () => {
  const cards = [{ name: "Judit Polgár" }, { name: "José Raúl Capablanca" }, { name: "Paul Morphy" }, { name: "Garry Kasparov" }];
  it("'j pol' → Judit Polgár; 'capa' → Capablanca; 'jose' matches José", () => {
    assert.deepEqual(searchLegends(cards, "j pol").map((c) => c.name), ["Judit Polgár"]);
    assert.deepEqual(searchLegends(cards, "capa").map((c) => c.name), ["José Raúl Capablanca"]);
    assert.deepEqual(searchLegends(cards, "JOSE").map((c) => c.name), ["José Raúl Capablanca"]);
    assert.deepEqual(searchLegends(cards, "polgar").map((c) => c.name), ["Judit Polgár"]);
  });
  it("every token must match a name token's prefix; empty matches all", () => {
    assert.deepEqual(searchLegends(cards, "paul kasp"), []);
    assert.deepEqual(searchLegends(cards, "orphy"), []);
    assert.equal(searchLegends(cards, "  ").length, 4);
  });
});

// regression: legend-count-vs-listed (staging pass 8-9-11 m5): Topalov's page said "2 positions" and listed none (he is
// the opponent in both positions he played). The card and the hero count what the page lists; visibility (D8-15) still
// counts either side.
describe("the shown position count is the playable one", () => {
  it("toLegendCard shows playableCount; isVisibleLegend still uses positionsCount", () => {
    const topalov = row({ slug: "veselin-topalov", name: "Veselin Topalov", positionsCount: 2, playableCount: 0 });
    assert.equal(toLegendCard(topalov, undefined).positionsCount, 0);
    assert.equal(isVisibleLegend(topalov, 1), true);
    const kasparov = row({ slug: "garry-kasparov", name: "Garry Kasparov", positionsCount: 2, playableCount: 1, playSlug: "kasparov-topalov-1999" });
    assert.equal(toLegendCard(kasparov, undefined).positionsCount, 1);
  });
});
