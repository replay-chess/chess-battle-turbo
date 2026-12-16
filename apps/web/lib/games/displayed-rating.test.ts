// regression: staging m15 (fix-b) — the rating a new bot / legend game shows for the member is the one the shell, Home
// and the hub show (P9's effective pool rating) while play-hub-v3 is on; the legacy Chess.com profile rating only while
// it is off.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { effectiveRating, SEED_POOLS } from "@repo/game-core/rating/seed";
import { ratingHeadline } from "@/lib/auth/viewer-dto";
import { replayTranscript } from "@repo/game-core/testing/harness";
import { buildTranscript } from "@repo/game-core/testing/scenarios";
import { displayedRatingFor, withOwnProvisional, withOwnReviewProvisional, withReviewProvisional } from "./displayed-rating";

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

// regression: staging 2026-12-04 m5/m15 — a bot / legend game showed "2800" while the hub and the shell said "2800?".
describe("withOwnProvisional (the one rating rule: '?' wherever the member's current pool rating shows)", () => {
  const bot = () => {
    const s = replayTranscript(buildTranscript("bot")).store.state;
    const me = s.you.color!;
    return { ...s, timeClass: "blitz" as const, players: { ...s.players, [me]: { ...s.players[me], rating: 2800, provisional: undefined } } };
  };
  it("a bot game's own seat gets the pool's provisional mark; the engine's seat is untouched", () => {
    const s = bot();
    const me = s.you.color!;
    const out = withOwnProvisional(s, pools);
    assert.equal(out.players[me].provisional, true, "no rated Blitz game yet: provisional");
    const them = me === "w" ? "b" : "w";
    assert.deepEqual(out.players[them], s.players[them]);
  });
  it("five rated games: no mark", () => {
    const rated = pools.map((p) => (p.pool === "BLITZ" ? { ...p, games: 5, source: "row" as const } : p));
    const s = bot();
    assert.equal(withOwnProvisional(s, rated).players[s.you.color!].provisional, false);
  });
  it("flag off (null), a live game (the socket marks it) or no rating: unchanged", () => {
    const s = bot();
    assert.equal(withOwnProvisional(s, null), s);
    assert.equal(withOwnProvisional({ ...s, mode: "ONLINE" }, pools).players[s.you.color!].provisional, undefined);
    const noRating = { ...s, players: { ...s.players, [s.you.color!]: { ...s.players[s.you.color!], rating: null } } };
    assert.equal(withOwnProvisional(noRating, pools), noRating);
  });
});


// fix-r3 (staging 2026-12-04 minor 4): the review bar of the 15+10 bot game read "2711" where the game chip read "2711?".
describe("withOwnReviewProvisional", () => {
  type Card = { name: string; rating: number | null; initials: string; kind: string; isYou: boolean; provisional?: boolean };
  const card = (isYou: boolean, kind: string, rating: number | null): Card => ({ name: isYou ? "You" : "Engine 1400", rating, initials: "Y", kind, isYou });
  const dto = (timeClass: string | null, you: "w" | "b" = "w") => ({
    game: { tc: { timeClass } },
    players: you === "w" ? { w: card(true, "member", 2711), b: card(false, "bot", 1400) } : { w: card(false, "bot", 1400), b: card(true, "member", 2711) },
  });

  it("marks the viewer's own card provisional in the game's pool, and only that card", () => {
    const out = withOwnReviewProvisional(dto("rapid"), pools);
    assert.equal(out.players.w.provisional, true);
    assert.equal("provisional" in out.players.b, false);
    assert.equal(withOwnReviewProvisional(dto("blitz", "b"), pools).players.b.provisional, true);
  });

  it("an established pool reads false; flags off (no pool ratings), an untimed game or no rating leave it alone", () => {
    const established = pools.map((r) => ({ ...r, games: 30 }));
    assert.equal(withOwnReviewProvisional(dto("rapid"), established).players.w.provisional, false);
    const d = dto("rapid");
    assert.equal(withOwnReviewProvisional(d, null), d);
    assert.equal(withOwnReviewProvisional(dto(null), pools).players.w.provisional, undefined);
    const noRating = { ...d, players: { ...d.players, w: { ...d.players.w, rating: null } } };
    assert.equal(withOwnReviewProvisional(noRating, pools).players.w.provisional, undefined);
  });

  // Fix round 4 (2026-12-15 staging m3): A was "2780?" when game 1 started and is established now (6 rated games, 2 of
  // them since game 1 started, game 1 included): the review of game 1 keeps the "?" of its start, like the number.
  it("the mark is the provisional state at the game's start (ratedSinceStart), not today's", () => {
    const now = pools.map((r) => ({ ...r, games: 6 }));
    assert.equal(withOwnReviewProvisional(dto("rapid"), now, 2).players.w.provisional, true, "4 rated games at the start");
    assert.equal(withOwnReviewProvisional(dto("rapid"), now, 1).players.w.provisional, false, "5 at the start: established then");
    assert.equal(withOwnReviewProvisional(dto("rapid"), now, 0).players.w.provisional, false);
    assert.equal(withOwnReviewProvisional(dto("rapid"), now, 99).players.w.provisional, true, "never below 0");
    assert.equal(withOwnReviewProvisional(dto("rapid"), now, null).players.w.provisional, false, "unknown: today's state");
  });
});

// fix-r5 F8 (2026-12-16 staging m3b): B was "2620?" when the game started; A's review showed B's card as "2620".
describe("withReviewProvisional (both cards)", () => {
  type Card = { name: string; rating: number | null; initials: string; kind: string; isYou: boolean; provisional?: boolean };
  const card = (isYou: boolean, kind: string, rating: number | null): Card => ({ name: isYou ? "You" : "TestPool22", rating, initials: "Y", kind, isYou });
  const human = (opp: "member" | "bot" | "legend" = "member") => ({ game: { tc: { timeClass: "blitz" } }, players: { w: card(true, "member", 2780), b: card(false, opp, 2620) } });

  it("a member opponent's card carries their provisional state at the game's start", () => {
    const out = withReviewProvisional(human(), pools, { ratedSinceStart: 0, oppPoolGames: 6, oppRatedSinceStart: 2 });
    assert.equal(out.players.b.provisional, true, "4 rated games at the start");
    assert.equal(out.players.w.provisional, true, "the own card as before");
    assert.equal(withReviewProvisional(human(), pools, { oppPoolGames: 6, oppRatedSinceStart: 1 }).players.b.provisional, false);
    assert.equal(withReviewProvisional(human(), pools, { oppPoolGames: null, oppRatedSinceStart: 0 }).players.b.provisional, true, "no row yet: a seed with no games");
  });

  it("bots, legends, no rating and flags off are untouched", () => {
    assert.equal("provisional" in withReviewProvisional(human("bot"), pools, { oppPoolGames: 0 }).players.b, false);
    assert.equal("provisional" in withReviewProvisional(human("legend"), pools, { oppPoolGames: 0 }).players.b, false);
    const d = human();
    assert.equal(withReviewProvisional(d, null, { oppPoolGames: 0 }), d);
    const noRating = { ...d, players: { ...d.players, b: { ...d.players.b, rating: null } } };
    assert.equal("provisional" in withReviewProvisional(noRating, pools, { oppPoolGames: 0 }).players.b, false);
  });
});
