// The member's rating written on a new bot / legend game (the `games.whiteRating` / `blackRating` snapshot that the
// in-game player bar, the result card and the review player bar read). Fix-b, staging m15: one member saw three numbers
// — the shell, Home and the hub read P9's effective pool rating ("Blitz 2800?": the Chess.com seed, clamped to 2800),
// while bot games stored the raw Chess.com profile rating of the game's time class (3275 in the game, 2711 in the
// review of a Rapid game). Phase-09 plan §8.8: player bars are "filled from player_ratings" and the shell's "source
// switches from the Chess.com rating to ours", so with `play-hub-v3` on the snapshot is the effective rating of the
// game's pool (the stored row, else the seed rule); a pool with nothing known stores no rating (the headline hides it
// too). With the flag off the legacy shell still shows the Chess.com profile rating, and so does the game.
import { ratingPoolOf, type TimeClass } from "@repo/game-core/rules/timeClass";
import type { EffectiveRating } from "@repo/game-core/rating/seed";
import { ratingFor, type RatingProfile } from "./start.server";

/** null = the legacy source (play-hub-v3 off); otherwise the viewer's effective ratings per pool. */
export type PoolRatings = readonly EffectiveRating[] | null;

export function displayedRatingFor(poolRatings: PoolRatings | undefined, profile: RatingProfile | null | undefined, timeClass: string): number | null {
  if (poolRatings) {
    const pool = ratingPoolOf(timeClass as TimeClass);
    const r = pool ? poolRatings.find((x) => x.pool === pool) : undefined;
    return r && r.source !== "default" ? Math.round(r.rating) : null;
  }
  return ratingFor(profile ?? undefined, timeClass);
}
