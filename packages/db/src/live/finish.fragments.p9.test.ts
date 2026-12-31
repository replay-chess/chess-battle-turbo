// The P9 finish fragment (phase-09 plan 8.6) as SQL text, its validation and ratedRowsOf. The real statement against
// Postgres (both rows in one statement, a replay changes nothing, the guard) is test/m9.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { finishFragments, finishGameSql, type FinishGameInput } from "./finish";
import { P3_FINISH_FRAGMENTS } from "./finish.fragments.p3";
import { P9_RATINGS_FRAGMENT, checkFinishRatings, ratedRowsOf, type FinishRatings } from "./finish.fragments.p9";

const base: FinishGameInput = {
  gameId: 42n,
  moves: "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6",
  clocksMs: [],
  plyCount: 6,
  fen: "r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4",
  whiteTimeMs: null,
  blackTimeMs: null,
  method: "resignation",
  winner: "w",
  pgn: null,
  endedAt: new Date("2026-11-18T09:30:00.000Z"),
};

const ratings: FinishRatings = {
  pool: "BLITZ",
  w: {
    userId: 7n, rating: 1192.4, rd: 61.2, volatility: 0.05999, games: 43, peak: 1231, peakAt: null,
    seededFrom: null, seedRating: null, seedRd: null, ratingAfter: 1192, ratingDelta: 8,
  },
  b: {
    userId: 9n, rating: 1203.7, rd: 88.1, volatility: 0.06, games: 21, peak: 1212, peakAt: null,
    seededFrom: "chesscom", seedRating: 1180, seedRd: 200, ratingAfter: 1204, ratingDelta: -8,
  },
};

describe("P9 finish fragment (plan 8.6)", () => {
  it("is inert without ratings: the statement is exactly P2's + P3's", () => {
    assert.deepEqual(finishFragments().map((f) => f.name), P3_FINISH_FRAGMENTS.map((f) => f.name));
    for (const input of [base, { ...base, ratings: null }]) {
      const sql = finishGameSql(input).text;
      assert.ok(!sql.includes("player_ratings"), "no pr CTE");
      assert.ok(!sql.includes("rated_rows"));
      assert.ok(!sql.includes('"ratingAfter"'));
    }
    assert.equal(finishGameSql({ ...base, ratings: null }).text, finishGameSql(base).text);
    assert.equal(finishGameSql(base, []).text.includes("pr AS ("), false);
  });

  it("with ratings: gp's SET gains ratingBefore/ratingAfter/ratingDelta, the pr upsert with the games guard, rated_rows; one statement", () => {
    const q = finishGameSql({ ...base, ratings });
    const sql = q.text;
    assert.equal(sql.split(";").length, 1);
    assert.match(sql, /UPDATE game_players p SET [\s\S]*"ratingAfter" = CASE WHEN p\.rated THEN \(CASE p\.color WHEN 'w'/);
    assert.match(sql, /"ratingDelta" = CASE WHEN p\.rated/);
    // regression: rating-before-stale (INTEGRATE-3, WP-L): ratingBefore is rewritten as after − delta, so a stored row
    // always reads after − before = delta (white 1192 − 8 = 1184, black 1204 + 8 = 1212).
    assert.match(sql, /UPDATE game_players p SET [\s\S]*"ratingBefore" = CASE WHEN p\.rated THEN \(CASE p\.color WHEN 'w'/);
    assert.ok(q.values.includes(1184) && q.values.includes(1212), "ratingBefore values are after − delta");
    assert.ok(sql.includes("pr AS ("));
    assert.match(sql, /INSERT INTO player_ratings/);
    assert.match(sql, /FROM g JOIN games x ON x\.id = g\.id AND x\.rated/);
    assert.match(sql, /WHERE v\.uid IN \(x\."whitePlayerId", x\."blackPlayerId"\)/);
    assert.match(sql, /ON CONFLICT \("userId", pool\) DO UPDATE/);
    assert.match(sql, /WHERE player_ratings\.games = EXCLUDED\.games - 1/);
    assert.ok(!/SET[^)]*"seededFrom" =/.test(sql.split("ON CONFLICT")[2] ?? ""), "the anchor is never overwritten");
    assert.ok(sql.includes("(SELECT count(*) FROM pr)::int AS rated_rows"));
    // P3's pieces stay, after P2's and before P9's.
    assert.ok(sql.indexOf("p3_jobs AS (") < sql.indexOf("pr AS ("));
    assert.ok(q.values.includes("BLITZ"));
    assert.ok(q.values.includes(1192) && q.values.includes(-8));
    // An explicit fragment list that already contains it does not duplicate it.
    assert.equal(finishGameSql({ ...base, ratings }, [P9_RATINGS_FRAGMENT]).text.match(/pr AS \(/g)?.length, 1);
  });

  it("refuses an unrated pool, the same user twice, games < 1 and values that do not fit", () => {
    assert.doesNotThrow(() => checkFinishRatings(ratings));
    assert.throws(() => checkFinishRatings({ ...ratings, pool: "CLASSICAL" as never }), /not rated/);
    assert.throws(() => checkFinishRatings({ ...ratings, b: { ...ratings.b, userId: 7n } }), /same user/);
    assert.throws(() => checkFinishRatings({ ...ratings, w: { ...ratings.w, games: 0 } }), /games/);
    assert.throws(() => checkFinishRatings({ ...ratings, w: { ...ratings.w, rating: Number.NaN } }), /not a number/);
    assert.throws(() => checkFinishRatings({ ...ratings, b: { ...ratings.b, ratingDelta: 40000 } }), /SMALLINT/);
    assert.throws(() => finishGameSql({ ...base, ratings: { ...ratings, pool: "UNTIMED" as never } }), /not rated/);
  });

  it("ratedRowsOf: null without the column, else the count", () => {
    assert.equal(ratedRowsOf({ extra: {} }), null);
    assert.equal(ratedRowsOf({ extra: { rated_rows: 2 } }), 2);
    assert.equal(ratedRowsOf({ extra: { rated_rows: 1n } }), 1);
    assert.equal(ratedRowsOf({ extra: { rated_rows: 0 } }), 0);
  });
});
