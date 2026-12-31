import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RatingHistory } from "@repo/contracts/http/players";
import { buildRatingHistory, downsample, headlinePool, headlineRating, headlineText, ratingHistoryAria, type RatedGameRow } from "./rating-history";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-11-30T12:00:00Z");
const WINDOW_START = NOW.getTime() - 90 * DAY;

function games(n: number, start = 1146): RatedGameRow[] {
  // n games spread over the last 89 days, a deterministic zig-zag with a clear peak.
  const rows: RatedGameRow[] = [];
  let r = start;
  for (let i = 0; i < n; i++) {
    const before = r;
    r += i === Math.floor(n * 0.6) ? 60 : i % 3 === 0 ? -7 : 5;
    rows.push({ endedAt: new Date(WINDOW_START + DAY + Math.floor((i * 88 * DAY) / n)), ratingBefore: before, ratingAfter: r });
  }
  return rows;
}

describe("buildRatingHistory (§8.14)", () => {
  it("≤ 60 points; first, last and peak kept; parses with the contract", () => {
    const rows = games(300);
    const h = buildRatingHistory({ pool: "blitz", rows, now: NOW });
    assert.ok(h.points.length <= 60, `${h.points.length} points`);
    assert.equal(RatingHistory.safeParse(h).success, true);
    const values = h.points.map((p) => p[1]);
    assert.equal(h.first, rows[0]!.ratingBefore);
    assert.equal(h.last, rows.at(-1)!.ratingAfter);
    assert.equal(values[0], h.first);
    assert.equal(values.at(-1), h.last);
    const allPeak = Math.max(rows[0]!.ratingBefore!, ...rows.map((r) => r.ratingAfter));
    assert.equal(h.peak, allPeak);
    assert.ok(values.includes(allPeak), "the peak point survives downsampling");
    assert.equal(h.delta, h.last! - h.first!);
    // points are in time order and in epoch seconds
    for (let i = 1; i < h.points.length; i++) assert.ok(h.points[i]![0] >= h.points[i - 1]![0]);
    assert.ok(h.points[0]![0] < 1e11);
  });

  it("few games: every point kept", () => {
    const rows = games(10);
    const h = buildRatingHistory({ pool: "rapid", rows, now: NOW });
    assert.equal(h.points.length, 11); // the starting rating + 10 games
  });

  it("empty window: no points, null figures, an aria sentence", () => {
    const h = buildRatingHistory({ pool: "blitz", rows: [], now: NOW });
    assert.deepEqual(h, { pool: "blitz", points: [], first: null, last: null, peak: null, peakAt: null, delta: null, aria: "blitz rating over 90 days: no rated games" });
    // rows outside the window are ignored
    const old = buildRatingHistory({ pool: "blitz", rows: [{ endedAt: new Date(WINDOW_START - DAY), ratingBefore: 1100, ratingAfter: 1110 }], now: NOW });
    assert.equal(old.points.length, 0);
  });

  it("a single event: the rating before and after it", () => {
    const at = new Date(NOW.getTime() - 3 * DAY);
    const h = buildRatingHistory({ pool: "bullet", rows: [{ endedAt: at, ratingBefore: 1500, ratingAfter: 1492 }], now: NOW });
    assert.deepEqual(h.points, [
      [Math.floor(at.getTime() / 1000), 1500],
      [Math.floor(at.getTime() / 1000), 1492],
    ]);
    assert.equal(h.delta, -8);
    assert.equal(h.peak, 1500);
  });

  it("window-start carry-over: a first row without ratingBefore starts from the latest rating before the window", () => {
    const at = new Date(NOW.getTime() - 40 * DAY);
    const h = buildRatingHistory({
      pool: "blitz",
      rows: [{ endedAt: at, ratingBefore: null, ratingAfter: 1210 }],
      carryOver: { at: new Date(WINDOW_START - 5 * DAY), rating: 1200 },
      now: NOW,
    });
    assert.deepEqual(h.points[0], [Math.floor(WINDOW_START / 1000), 1200]);
    assert.equal(h.first, 1200);
    assert.equal(h.last, 1210);
    assert.equal(h.delta, 10);
  });

  it("aria string", () => {
    const h = buildRatingHistory({ pool: "blitz", rows: [{ endedAt: new Date(NOW.getTime() - DAY), ratingBefore: 1146, ratingAfter: 1184 }], now: NOW });
    assert.equal(h.aria, "blitz rating over 90 days, from 1146 to 1184, peak 1184");
    assert.equal(ratingHistoryAria("blitz", 1146, 1184, 1231), "blitz rating over 90 days, from 1146 to 1184, peak 1231");
  });

  it("downsample keeps the last point of each bucket", () => {
    const pts = Array.from({ length: 10 }, (_, i) => ({ t: i * 10, r: 1000 + i }));
    const kept = downsample(pts, 0, 100, 5, 9);
    assert.ok(kept.length <= 5);
    assert.deepEqual(kept[0], pts[0]);
    assert.deepEqual(kept.at(-1), pts[9]);
  });
});

describe("headline rating (§8.14)", () => {
  it("the pool with the most rated games in 90 days; ties blitz > rapid > bullet", () => {
    assert.equal(headlinePool({ bullet: 3, blitz: 10, rapid: 4 }), "blitz");
    assert.equal(headlinePool({ bullet: 12, blitz: 10 }), "bullet");
    assert.equal(headlinePool({ bullet: 5, blitz: 5, rapid: 5 }), "blitz");
    assert.equal(headlinePool({ bullet: 5, rapid: 5 }), "rapid");
    assert.equal(headlinePool({}), null);
  });

  it("provisional below 5 games", () => {
    const h = headlineRating({ ratedGames90d: { blitz: 4 }, ratings: { blitz: { rating: 1184, games: 4 } } })!;
    assert.deepEqual(h, { label: "Blitz", rating: 1184, provisional: true, source: "replay" });
    assert.equal(headlineText(h), "BLITZ 1184?");
    assert.equal(headlineText(headlineRating({ ratedGames90d: { blitz: 9 }, ratings: { blitz: { rating: 1184, games: 9 } } })!), "BLITZ 1184");
  });

  it("no Replay rating: the linked account's rating, labelled with the provider", () => {
    const h = headlineRating({ ratedGames90d: {}, ratings: {}, linked: [{ provider: "chesscom", ratings: { blitz: 1179, rapid: 1220 } }] })!;
    assert.equal(headlineText(h), "CHESS.COM 1179");
    assert.equal(headlineRating({ ratedGames90d: {}, ratings: {}, linked: [] }), null);
  });

  it("no games in 90 days but an older Replay rating: that rating", () => {
    assert.equal(headlineRating({ ratedGames90d: {}, ratings: { rapid: { rating: 1300, games: 30 } } })?.label, "Rapid");
  });
});
