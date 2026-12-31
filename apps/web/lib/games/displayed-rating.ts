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
import { isProvisional } from "@repo/game-core/rating/game";
import type { GameState } from "@repo/game-core/machine/types";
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

/**
 * The one rating rule (fix-r2, staging 2026-12-04 m4/m5/m15), for every surface that shows a member's rating:
 *   - the number is the member's EFFECTIVE rating (the player_ratings row, else the seed rule) of ONE pool, rounded;
 *   - the pool is the pool of the time control the surface is about: a game (its own time class: Classical counts as
 *     Rapid), the hub's chip (the time control on screen, a legend position's own clock included); the shell and
 *     Home show the headline pool and name it ("Blitz 2780?");
 *   - a game keeps the snapshot taken when it was created (games.whiteRating/blackRating = game_players.ratingBefore;
 *     a rematch takes the ratings of that moment too, never its parent's); a rated game's result shows before → after;
 *   - "?" follows the pool's provisional state (fewer than 5 rated games) wherever the number is the member's current
 *     pool rating: the shell, Home, the hub and the bars of a game being played (live games: the socket; bot and legend
 *     games: withOwnProvisional below). Archive rows show the stored snapshot number without "?".
 * With `play-hub-v3` off the legacy Chess.com profile rating stays, with no "?".
 *
 * A bot / legend game's own seat gets the pool's provisional mark (the socket marks live games; local games never meet
 * it, so a member saw "2800" in the game and "2800?" on the hub). The engine's seat is untouched.
 */
export function withOwnProvisional<S extends GameState>(snapshot: S, poolRatings: PoolRatings | undefined): S {
  if (!poolRatings || snapshot.mode !== "BOT" || snapshot.you.role !== "player") return snapshot;
  const side = snapshot.you.color;
  if (!side) return snapshot;
  const seat = snapshot.players[side];
  if (seat.isBot || seat.rating === null || seat.provisional !== undefined) return snapshot;
  const pool = ratingPoolOf(snapshot.timeClass);
  const r = pool ? poolRatings.find((x) => x.pool === pool) : undefined;
  if (!r || r.source === "default") return snapshot;
  return { ...snapshot, players: { ...snapshot.players, [side]: { ...seat, provisional: isProvisional(r.games) } } };
}

/**
 * The review's own player card gets the pool's provisional mark too (fix-r3, staging 2026-12-04 minor 4: the game chip
 * read "2711?" and the review bar of the same game "2711"): the viewer's card, when it shows a rating, in the pool of the
 * game's time class, by the same rule as `withOwnProvisional`. Other cards are untouched. `poolRatings` null or absent
 * (play-hub-v3 off: the legacy rating, no "?") leaves the payload as it is.
 *
 * Decision (fix round 4, 2026-12-15 staging m3): the card shows the game's SNAPSHOT, so the "?" is the provisional state
 * at the start of the game, like the number beside it (the rating before the game). A member who was "2780?" when the
 * game started reads "2780?" in its review for good, even after leaving the provisional band. `ratedSinceStart` (the
 * review read's column: the pool's rated games finished since the game started, this one included) turns the pool's
 * games now into the games then; without it (another caller) the current state is used, as before.
 */
type ReviewCardLike = { isYou: boolean; kind: string; rating: number | null; provisional?: boolean };
export function withOwnReviewProvisional<D extends { game: { tc: { timeClass: string | null } }; players: { w: ReviewCardLike; b: ReviewCardLike } }>(
  dto: D,
  poolRatings: PoolRatings | undefined,
  ratedSinceStart?: number | null,
): D {
  if (!poolRatings || !dto.game.tc.timeClass) return dto;
  const side = dto.players.w.isYou ? "w" : dto.players.b.isYou ? "b" : null;
  if (!side) return dto;
  const card = dto.players[side];
  if (card.kind !== "member" || card.rating === null || card.provisional !== undefined) return dto;
  const pool = ratingPoolOf(dto.game.tc.timeClass as TimeClass);
  const r = pool ? poolRatings.find((x) => x.pool === pool) : undefined;
  if (!r || r.source === "default") return dto;
  const gamesAtStart = typeof ratedSinceStart === "number" ? Math.max(0, r.games - ratedSinceStart) : r.games;
  return { ...dto, players: { ...dto.players, [side]: { ...card, provisional: isProvisional(gamesAtStart) } } };
}

/** What the review read knows about the provisional state at the game's start (review-sql PLAYER_COLUMNS). */
export type ReviewProvisionalFacts = { ratedSinceStart?: number | null; oppPoolGames?: number | null; oppRatedSinceStart?: number | null };

/**
 * Both review cards' "?" (fix-r5 F8, 2026-12-16 staging m3b: the OPPONENT's card read "2620" for a player who was
 * "2620?" when the game started; round 4 fixed the viewer's own only). The own card as `withOwnReviewProvisional`; a
 * member opponent's card from their pool's rated games then (their games now, `oppPoolGames`, null = no row yet = a
 * seed with none, minus `oppRatedSinceStart`). Bots, legends and imported players are untouched, and so is everything
 * with `poolRatings` null (play-hub-v3 off: the legacy ratings, no "?").
 */
export function withReviewProvisional<D extends { game: { tc: { timeClass: string | null } }; players: { w: ReviewCardLike; b: ReviewCardLike } }>(
  dto: D,
  poolRatings: PoolRatings | undefined,
  facts: ReviewProvisionalFacts,
): D {
  const own = withOwnReviewProvisional(dto, poolRatings, facts.ratedSinceStart);
  if (!poolRatings || !own.game.tc.timeClass) return own;
  const side = own.players.w.isYou ? "b" : own.players.b.isYou ? "w" : null;
  if (!side) return own;
  const card = own.players[side];
  if (card.kind !== "member" || card.rating === null || card.provisional !== undefined) return own;
  const gamesAtStart = Math.max(0, (facts.oppPoolGames ?? 0) - (facts.oppRatedSinceStart ?? 0));
  return { ...own, players: { ...own.players, [side]: { ...card, provisional: isProvisional(gamesAtStart) } } };
}
