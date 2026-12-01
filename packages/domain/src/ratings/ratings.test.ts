// Pure parts of the ratings use cases (phase-09 plan 7.7, 8.7): reading the statement's row into effective ratings, the
// seed inputs from P4's RatingsV1 columns, and the SQL shapes. The statements against Postgres with real linked
// accounts are test/ratings.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { effectiveRatingsOf, getEffectiveRatingsSql } from "./getEffectiveRatings";
import { seedInputsOf } from "./inputs";
import { insertSeedRowsSql, seedInputsSql } from "./seedPlayerRatings";

const chesscom = { v: 1, blitz: { rating: 1184, best: 1260, games: 412 }, rapid: { rating: 1231, best: null, games: 7 }, daily: { rating: 1400, best: null, games: 30 } };
const lichess = { v: 1, bullet: { rating: 1650, best: null, games: 120 }, blitz: { rating: 1500, best: null, games: 300 } };

describe("ratings use cases (pure)", () => {
  it("seedInputsOf maps RatingsV1 to the rule's provider pools; a malformed value reads as linked with no pools", () => {
    const inputs = seedInputsOf({ userId: 1n, initialRating: null, ratingBand: "R1200_1600", chesscom, lichess });
    assert.deepEqual(inputs.chesscom, { blitz: { rating: 1184, games: 412 }, rapid: { rating: 1231, games: 7 } });
    assert.deepEqual(inputs.lichess, { bullet: { rating: 1650, games: 120 }, blitz: { rating: 1500, games: 300 } });
    assert.equal(inputs.ratingBand, "R1200_1600");
    const odd = seedInputsOf({ userId: 1n, initialRating: 900, ratingBand: "NOT_A_BAND", chesscom: { v: 2 }, lichess: null });
    assert.deepEqual(odd.chesscom, {});
    assert.equal(odd.lichess, null);
    assert.equal(odd.ratingBand, null);
  });

  it("effectiveRatingsOf: stored rows win per pool; the others follow the seed rule or the defaults", () => {
    const out = effectiveRatingsOf({
      userId: 5n,
      ref: "cuser5",
      initialRating: null,
      ratingBand: null,
      chesscom,
      lichess,
      rows: [{ pool: "BLITZ", rating: 1192.5, rd: 61.9, volatility: 0.0599, games: 43, peak: 1231, seededFrom: "chesscom", updatedAt: "2026-11-17T20:15:00.123" }],
    });
    assert.equal(out.pools.BLITZ.source, "row");
    assert.equal(out.pools.BLITZ.rating, 1192.5);
    assert.equal(out.pools.BLITZ.updatedAt?.toISOString(), "2026-11-17T20:15:00.123Z", "timestamp(3) read as UTC");
    // RAPID: Chess.com with 7 games → RD 250; BULLET: only Lichess played → 1650 − 250.
    assert.deepEqual([out.pools.RAPID.source, out.pools.RAPID.rating, out.pools.RAPID.rd], ["seed", 1231, 250]);
    assert.deepEqual([out.pools.BULLET.source, out.pools.BULLET.rating, out.pools.BULLET.seededFrom], ["seed", 1400, "lichess"]);
    const blank = effectiveRatingsOf({ userId: 6n, ref: "cuser6", initialRating: null, ratingBand: null, chesscom: null, lichess: null, rows: null });
    for (const p of ["BULLET", "BLITZ", "RAPID"] as const) assert.deepEqual([blank.pools[p].source, blank.pools[p].rating, blank.pools[p].rd], ["default", 1500, 350]);
  });

  it("statements: one read for many users; the seed insert never overwrites", () => {
    const read = getEffectiveRatingsSql([1n, 2n]).text;
    assert.match(read, /LEFT JOIN LATERAL/);
    assert.match(read, /WHERE u\.id = ANY\(\$1::bigint\[\]\)/);
    assert.match(read, /provider = 'CHESSCOM'/);
    assert.match(read, /provider = 'LICHESS'/);
    assert.equal(read.split(";").length, 1);
    const ins = insertSeedRowsSql([{ userId: 1n, seed: { pool: "BLITZ", rating: 1184, rd: 200, volatility: 0.06, seededFrom: "chesscom" } }]);
    assert.match(ins.text, /ON CONFLICT \("userId", pool\) DO NOTHING/);
    assert.match(ins.text, /"seedRating", "seedRd", "updatedAt"/);
    assert.match(ins.text, /\(now\(\) AT TIME ZONE 'UTC'\)/);
    assert.match(seedInputsSql(3n).text, /WHERE u\.id = \$1/);
  });
});
