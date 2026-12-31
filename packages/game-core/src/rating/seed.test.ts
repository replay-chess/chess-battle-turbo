import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CHESSCOM_ESTABLISHED_GAMES,
  LICHESS_OFFSET,
  RATING_BAND_MIDPOINTS,
  RATING_DEFAULTS,
  SEED_MAX,
  SEED_MIN,
  effectiveRating,
  seedFor,
  seedsFor,
} from "./seed";

describe("game rating seeds (phase-09 plan 8.7)", () => {
  it("Chess.com with ≥ 10 games in the pool: its rating, RD 200", () => {
    const s = seedFor("BLITZ", { chesscom: { blitz: { rating: 1184, games: 412 } } });
    assert.deepEqual(s, { pool: "BLITZ", rating: 1184, rd: 200, volatility: 0.06, seededFrom: "chesscom" });
    assert.equal(seedFor("BLITZ", { chesscom: { blitz: { rating: 1184, games: CHESSCOM_ESTABLISHED_GAMES } } })?.rd, 200);
  });

  it("Chess.com with 1–9 games: RD 250; 0 games falls through to the next rule", () => {
    assert.equal(seedFor("RAPID", { chesscom: { rapid: { rating: 1231, games: 9 } } })?.rd, 250);
    assert.equal(seedFor("RAPID", { chesscom: { rapid: { rating: 1231, games: 1 } } })?.rd, 250);
    const fallthrough = seedFor("RAPID", { chesscom: { rapid: { rating: 1231, games: 0 } }, lichess: { rapid: { rating: 1500, games: 3 } } });
    assert.equal(fallthrough?.seededFrom, "lichess");
    assert.equal(fallthrough?.rating, 1500 - LICHESS_OFFSET.RAPID);
  });

  it("Chess.com is preferred over Lichess; Lichess subtracts the per-pool offset (D8), RD 250", () => {
    const both = { chesscom: { blitz: { rating: 1100, games: 50 } }, lichess: { blitz: { rating: 1600, games: 900 } } };
    assert.equal(seedFor("BLITZ", both)?.seededFrom, "chesscom");
    assert.deepEqual(seedFor("BULLET", { lichess: { bullet: { rating: 1700, games: 2 } } }), {
      pool: "BULLET",
      rating: 1450,
      rd: 250,
      volatility: 0.06,
      seededFrom: "lichess",
    });
    assert.equal(seedFor("BLITZ", { lichess: { blitz: { rating: 1700, games: 2 } } })?.rating, 1500);
    assert.equal(seedFor("RAPID", { lichess: { rapid: { rating: 1700, games: 2 } } })?.rating, 1550);
  });

  it("onboarding level: initialRating, else the band midpoint (P5's table), RD 300, self", () => {
    assert.deepEqual(seedFor("BLITZ", { initialRating: 1320, ratingBand: "R1200_1600" }), {
      pool: "BLITZ",
      rating: 1320,
      rd: 300,
      volatility: 0.06,
      seededFrom: "self",
    });
    assert.equal(seedFor("BULLET", { ratingBand: "R1600_2000" })?.rating, 1800);
    assert.equal(seedFor("BULLET", { ratingBand: "NEW_TO_CHESS" })?.rating, 600);
    assert.deepEqual(RATING_BAND_MIDPOINTS, { NEW_TO_CHESS: 600, UNDER_800: 700, R800_1200: 1000, R1200_1600: 1400, R1600_2000: 1800, R2000_PLUS: 2100 });
    // A pool the linked account never played falls back to the level.
    assert.equal(seedFor("BULLET", { chesscom: { blitz: { rating: 1184, games: 42 } }, ratingBand: "UNDER_800" })?.seededFrom, "self");
  });

  it("nothing known: no seed (no row is written; 1500 / 350 apply)", () => {
    assert.equal(seedFor("BLITZ", {}), null);
    assert.equal(seedFor("BLITZ", { chesscom: null, lichess: null, initialRating: null, ratingBand: null }), null);
    assert.deepEqual(seedsFor({}), []);
  });

  it("clamps every seed to 400 … 2800 and rounds", () => {
    assert.equal(seedFor("BLITZ", { chesscom: { blitz: { rating: 3100, games: 2000 } } })?.rating, SEED_MAX);
    assert.equal(seedFor("BULLET", { lichess: { bullet: { rating: 500, games: 5 } } })?.rating, SEED_MIN);
    assert.equal(seedFor("BLITZ", { initialRating: 1234.6 })?.rating, 1235);
    assert.equal(seedFor("BLITZ", { chesscom: { blitz: { rating: 0, games: 3 } } })?.rating, SEED_MIN);
  });

  it("seedsFor returns one seed per pool that a rule covers, in BULLET, BLITZ, RAPID order", () => {
    const seeds = seedsFor({ chesscom: { blitz: { rating: 1184, games: 42 }, rapid: { rating: 1231, games: 12 } } });
    assert.deepEqual(seeds.map((s) => [s.pool, s.rating, s.rd]), [["BLITZ", 1184, 200], ["RAPID", 1231, 200]]);
    assert.equal(seedsFor({ initialRating: 900 }).length, 3);
  });

  it("effectiveRating: the stored row wins, then the seed, then the defaults", () => {
    const at = new Date("2026-11-10T12:00:00Z");
    const row = { rating: 1192.4, rd: 61.8, volatility: 0.0599, games: 43, peak: 1231, seededFrom: "chesscom", updatedAt: at };
    const fromRow = effectiveRating("BLITZ", row, { chesscom: { blitz: { rating: 900, games: 99 } } });
    assert.equal(fromRow.source, "row");
    assert.equal(fromRow.rating, 1192.4);
    assert.equal(fromRow.games, 43);
    assert.equal(fromRow.updatedAt, at);
    const fromSeed = effectiveRating("BLITZ", null, { lichess: { blitz: { rating: 1400, games: 10 } } });
    assert.deepEqual(
      { source: fromSeed.source, rating: fromSeed.rating, rd: fromSeed.rd, games: fromSeed.games, seededFrom: fromSeed.seededFrom },
      { source: "seed", rating: 1200, rd: 250, games: 0, seededFrom: "lichess" },
    );
    const fallback = effectiveRating("RAPID", undefined, {});
    assert.equal(fallback.source, "default");
    assert.equal(fallback.rating, RATING_DEFAULTS.rating);
    assert.equal(fallback.rd, RATING_DEFAULTS.rd);
    assert.equal(fallback.volatility, RATING_DEFAULTS.volatility);
  });
});
