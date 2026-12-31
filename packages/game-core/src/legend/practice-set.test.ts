// The legend-practice set (phase-08 plan 8.3, 12.1).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { available, legendSet, nextInSet, practiceSet, upcomingHint, type PracticeItem } from "./practice-set";

const item = (slug: string, id: number, order: number | null, hero: string | null, extra: Partial<PracticeItem> = {}): PracticeItem => ({
  slug, id: BigInt(id), isActive: true, verified: true, practiceOrder: order, availableFrom: null, heroLegendSlug: hero,
  heroLegendName: hero === "paul-morphy" ? "Paul Morphy" : hero, eventDate: null, ...extra,
});
// Inserted out of order on purpose (ids follow the seed, not the set).
const ITEMS: PracticeItem[] = [
  item("opera-game", 1, 5, "paul-morphy", { eventDate: "1858-01-01" }),
  item("kasparov-topalov-1999", 2, 1, "garry-kasparov"),
  item("byrne-fischer-1956", 3, 2, "bobby-fischer"),
  item("anderssen-kieseritzky-1851", 4, 3, "adolf-anderssen"),
  item("topalov-shirov-1998", 5, 4, "alexei-shirov"),
  item("paulsen-morphy-1857", 6, null, "paul-morphy", { eventDate: "1857-11-08" }),
  item("morphy-anderssen-1858-game-9", 7, null, "paul-morphy", { eventDate: "1858-12-27", isActive: false, verified: false }),
];
const NOW = new Date("2026-11-18T10:00:00Z");

describe("practiceSet / nextInSet", () => {
  it("orders KT, BF, AK, TS, Opera and leaves out legend-detail and unverified rows", () => {
    assert.deepEqual(practiceSet(ITEMS).map((p) => p.slug), ["kasparov-topalov-1999", "byrne-fischer-1956", "anderssen-kieseritzky-1851", "topalov-shirov-1998", "opera-game"]);
  });
  it("Next follows the set and wraps from the Opera Game to KT", () => {
    assert.equal(nextInSet(ITEMS, "kasparov-topalov-1999", NOW)?.slug, "byrne-fischer-1956");
    assert.equal(nextInSet(ITEMS, "opera-game", NOW)?.slug, "kasparov-topalov-1999");
  });
  it("a single available item → null", () => {
    const later = new Date("2027-01-01T00:00:00Z");
    const only = ITEMS.map((p) => (p.slug === "opera-game" || p.practiceOrder === null ? p : { ...p, availableFrom: later }));
    assert.equal(nextInSet(only, "opera-game", NOW), null);
    assert.equal(nextInSet(ITEMS, "unknown-slug", NOW), null);
  });
  it("a future availableFrom is excluded at now, included after it, and produces the hint", () => {
    const future = new Date("2026-12-05T08:00:00Z");
    const items = ITEMS.map((p) => (p.slug === "byrne-fischer-1956" ? { ...p, availableFrom: future, heroLegendName: "Bobby Fischer" } : p));
    assert.equal(available(items[2]!, NOW), false);
    assert.equal(nextInSet(items, "kasparov-topalov-1999", NOW)?.slug, "anderssen-kieseritzky-1851");
    assert.equal(nextInSet(items, "kasparov-topalov-1999", new Date("2026-12-05T08:00:00Z"))?.slug, "byrne-fischer-1956");
    assert.equal(upcomingHint(items, NOW), "Bobby Fischer positions arrive in December");
    assert.equal(upcomingHint(ITEMS, NOW), null);
  });
  it("a position outside the set uses its legend's own order (Morphy: Opera first, then Paulsen–Morphy by date)", () => {
    assert.deepEqual(legendSet(ITEMS, "paul-morphy").map((p) => p.slug), ["opera-game", "paulsen-morphy-1857"]);
    assert.equal(nextInSet(ITEMS, "paulsen-morphy-1857", NOW)?.slug, "opera-game");
  });
});
