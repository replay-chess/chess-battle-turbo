// fix-r6 (coach run 8: the legacy profile's rating cards read the Chess.com profile, 3246 against the sidebar's 2679).
import assert from "node:assert/strict";
import { test } from "node:test";
import { viewerRatingsOf } from "@/lib/auth/viewer-dto";
import { legacyReplayRatings } from "./legacy-ratings";

const row = (pool: string, rating: number, games: number) => ({ pool, rating, rd: 60, volatility: 0.06, games, peak: null, seededFrom: null, updatedAt: "2026-12-16T09:00:00.000Z" });

test("the profile shows the sidebar's numbers: the player_ratings rows, rounded, with ? while provisional", () => {
  const src = {
    gameRatings: [row("BLITZ", 2679.4, 30), row("RAPID", 2056, 3)],
    // A linked Chess.com account whose blitz is 3246: never the profile's ReplayChess rating once a row exists.
    linkedAccounts: [{ provider: "CHESSCOM", ratings: { blitz: { rating: 3246, games: 900 }, bullet: { rating: 3000, games: 50 } } }],
    initialRating: null,
    ratingBand: null,
  };
  const out = legacyReplayRatings(src);
  assert.deepEqual(out.blitz, { rating: 2679, provisional: false });
  assert.deepEqual(out.rapid, { rating: 2056, provisional: true });
  // The same numbers as the viewer's (the sidebar's) effective ratings.
  const viewer = viewerRatingsOf(src);
  for (const r of viewer) {
    const key = r.pool.toLowerCase() as "bullet" | "blitz" | "rapid";
    if (r.source !== "default") assert.equal(out[key]?.rating, Math.round(r.rating), r.pool);
  }
});

test("a pool with nothing known shows no number", () => {
  assert.deepEqual(legacyReplayRatings({ gameRatings: [], linkedAccounts: [], initialRating: null, ratingBand: null }), { bullet: null, blitz: null, rapid: null });
});
