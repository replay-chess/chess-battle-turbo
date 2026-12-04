// regression: staging m15 (fix-b) — the rating a new bot / legend game shows for the member is the one the shell, Home
// and the hub show (P9's effective pool rating) while play-hub-v3 is on; the legacy Chess.com profile rating only while
// it is off.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { effectiveRating, SEED_POOLS } from "@repo/game-core/rating/seed";
import { ratingHeadline } from "@/lib/auth/viewer-dto";
import { displayedRatingFor } from "./displayed-rating";

// The staging member: a linked Chess.com account far above the seed clamp (Blitz 3275, Rapid 2711), no rated game yet.
const chesscom = { blitz: { rating: 3275, games: 400 }, rapid: { rating: 2711, games: 40 }, bullet: { rating: 3100, games: 900 } };
const pools = SEED_POOLS.map((pool) => effectiveRating(pool, null, { chesscom, lichess: null, initialRating: null, ratingBand: null }));
const profile = { bulletRating: 3100, blitzRating: 3275, rapidRating: 2711 };

describe("displayedRatingFor", () => {
  it("play-hub-v3 on: the game shows the shell's number for its pool (the clamped seed), never the raw Chess.com one", () => {
    assert.equal(ratingHeadline(pools), "Blitz 2800?");
    assert.equal(displayedRatingFor(pools, profile, "BLITZ"), 2800);
    assert.equal(displayedRatingFor(pools, profile, "RAPID"), 2711);
    assert.equal(displayedRatingFor(pools, profile, "CLASSICAL"), 2711, "30+0 rates in the Rapid pool");
    assert.equal(displayedRatingFor(pools, null, "BLITZ"), 2800, "no profile read needed");
  });

  it("a pool with nothing known shows no rating (the headline hides it too)", () => {
    const none = SEED_POOLS.map((pool) => effectiveRating(pool, null, { chesscom: null, lichess: null, initialRating: null, ratingBand: null }));
    assert.equal(ratingHeadline(none), null);
    assert.equal(displayedRatingFor(none, profile, "BLITZ"), null);
  });

  it("play-hub-v3 off (null): the legacy Chess.com profile rating of the time class, as the legacy shell shows", () => {
    assert.equal(displayedRatingFor(null, profile, "BLITZ"), 3275);
    assert.equal(displayedRatingFor(null, profile, "RAPID"), 2711);
    assert.equal(displayedRatingFor(null, null, "BLITZ"), null);
  });
});
