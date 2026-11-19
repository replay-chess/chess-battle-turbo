// Display rules (phase-09 plan 8.8).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { formatDelta, headlineLabel, headlinePool, MINUS, poolLabel, ratingChangeLine, ratingText, signedDelta } from "./display";

describe("rating display", () => {
  it("rounds and marks provisional ratings with ?", () => {
    assert.equal(ratingText(1184.4, 12), "1184");
    assert.equal(ratingText(1183.6, 4), "1184?");
    assert.equal(ratingText(1500, 0), "1500?");
    assert.equal(ratingText(1500, 5), "1500");
  });

  it("formats deltas with U+2212", () => {
    assert.equal(MINUS, "−");
    assert.equal(formatDelta(8), "(+8)");
    assert.equal(formatDelta(-8), "(−8)");
    assert.equal(formatDelta(0), "(0)");
    assert.equal(formatDelta(-0.4), "(0)");
    assert.equal(signedDelta(12), "+12");
    assert.ok(!formatDelta(-3).includes("-"), "never the hyphen-minus");
  });

  it("writes the result-card line", () => {
    assert.equal(ratingChangeLine("BLITZ", 1184, 1192), "Blitz 1184 → 1192 (+8)");
    assert.equal(ratingChangeLine("RAPID", 1500.4, 1491.6), "Rapid 1500 → 1492 (−8)");
    assert.equal(ratingChangeLine("BULLET", 900, 900), "Bullet 900 → 900 (0)");
    assert.equal(poolLabel("BULLET"), "Bullet");
  });

  it("the headline pool has the most rated games; ties → Blitz; nothing → hidden", () => {
    assert.equal(headlinePool([]), null);
    assert.equal(headlineLabel([]), null);
    const rows = [
      { pool: "BULLET" as const, rating: 1050, games: 3 },
      { pool: "BLITZ" as const, rating: 1184, games: 3 },
      { pool: "RAPID" as const, rating: 1290, games: 9 },
    ];
    assert.equal(headlinePool(rows), "RAPID");
    assert.equal(headlineLabel(rows), "Rapid 1290");
    assert.equal(headlinePool(rows.slice(0, 2)), "BLITZ");
    assert.equal(headlineLabel(rows.slice(0, 2)), "Blitz 1184?");
    const seeds = [
      { pool: "RAPID" as const, rating: 1400, games: 0 },
      { pool: "BULLET" as const, rating: 1400, games: 0 },
    ];
    assert.equal(headlinePool(seeds), "RAPID", "a tie without Blitz goes to Rapid");
    assert.equal(headlinePool([...seeds, { pool: "BLITZ", rating: 1400, games: 0 }]), "BLITZ");
  });
});
