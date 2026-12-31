// The arena store (phase-12 plan §12.1 `arenaStore.test.ts`, §4.4, §5.4): idle → searching → matched → in_game → idle;
// cancel; search_ended per reason; reconnect re-emits find_match and keeps the original `since`; auto-navigate only in
// the visible arena tab.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { SEARCH_ENDED_REASONS, TOURNAMENT_MATCHED_NAV_MS } from "@repo/contracts/socket/tournament";
import { personFixture, BLACK_REF, TOURNAMENT_GAME_REF, TOURNAMENT_SLUG } from "@repo/contracts/socket/fixtures/tournament";
import {
  arenaEntry,
  dispatchArena,
  IDLE,
  MATCHED_NAV_MS,
  matchedCountdownMs,
  needsReEmit,
  reduceArena,
  searchingSlug,
  shouldAutoNavigate,
  useArenaStore,
  type ArenaEntry,
} from "./arenaStore";

const T0 = 1_793_563_200_000;
const opponent = personFixture(BLACK_REF, {}, 1212);
const paired = (receivedAt: number) =>
  ({ type: "paired", gameRef: TOURNAMENT_GAME_REF, color: "w", opponent, positionLabel: "Morphy vs Duke Karl, Paris 1858", receivedAt }) as const;

describe("reduceArena", () => {
  it("walks idle → searching → matched → in_game → idle", () => {
    let e: ArenaEntry = IDLE;
    e = reduceArena(e, { type: "find", now: T0 });
    assert.equal(e.state, "searching");
    assert.equal(e.pending, true, "the button shows the search before the ack");
    e = reduceArena(e, { type: "find_ok", since: T0 + 40 });
    assert.deepEqual([e.state, e.pending, e.since], ["searching", false, T0 + 40], "the pool's since wins");
    e = reduceArena(e, paired(T0 + 7_000));
    assert.equal(e.state, "matched");
    assert.equal(e.autoNavAt, T0 + 7_000 + MATCHED_NAV_MS);
    assert.equal(e.since, T0 + 40, "the search's since stays for the arena_paired wait (QA: arena-telemetry-missing)");
    assert.equal(e.opponent?.displayName, opponent.displayName);
    e = reduceArena(e, { type: "in_game", gameRef: TOURNAMENT_GAME_REF });
    assert.deepEqual([e.state, e.gameRef, e.color], ["in_game", TOURNAMENT_GAME_REF, "w"], "the colour of the paired game is kept");
    e = reduceArena(e, { type: "game_ended" });
    assert.deepEqual(e, IDLE);
  });

  it("a server report of the paired game keeps the match card counting (regression: arena-match-card-skipped)", () => {
    // `tournament:game_started` and TOU-7 report the game the moment INT-10 made it, before the 5 s are up.
    const OTHER_GAME_REF = "cothergame0000000000000000";
    const m = reduceArena(reduceArena(IDLE, { type: "find", now: T0 }), paired(T0 + 7_000));
    assert.equal(reduceArena(m, { type: "in_game", gameRef: TOURNAMENT_GAME_REF, source: "server" }), m);
    const other = reduceArena(m, { type: "in_game", gameRef: OTHER_GAME_REF, source: "server" });
    assert.deepEqual([other.state, other.gameRef], ["in_game", OTHER_GAME_REF], "a different game is still followed");
    assert.equal(reduceArena(m, { type: "watch_sync", me: { inGameRef: TOURNAMENT_GAME_REF, searching: null } }), m, "a reconnect's watch ack keeps it too");
    // The auto-navigation (or Go to Game) moves it on; the game's end clears an unopened card.
    assert.equal(reduceArena(m, { type: "in_game", gameRef: TOURNAMENT_GAME_REF }).state, "in_game");
    assert.deepEqual(reduceArena(m, { type: "game_ended" }), IDLE);
  });

  it("the match card's count equals the contract's", () => {
    assert.equal(MATCHED_NAV_MS, TOURNAMENT_MATCHED_NAV_MS);
  });

  it("cancel and a negative ack go back to idle; find while searching or playing is a no-op", () => {
    const s = reduceArena(IDLE, { type: "find", now: T0 });
    assert.deepEqual(reduceArena(s, { type: "cancel" }), IDLE);
    assert.deepEqual(reduceArena(s, { type: "find_failed" }), IDLE);
    assert.equal(reduceArena(s, { type: "find", now: T0 + 5 }), s);
    const g = reduceArena(IDLE, { type: "in_game", gameRef: TOURNAMENT_GAME_REF });
    assert.equal(reduceArena(g, { type: "find", now: T0 }), g);
    assert.equal(reduceArena(g, { type: "cancel" }), g, "a running game is never cancelled from the card");
  });

  it("search_ended: every reason goes idle; ended, moved and removed leave a banner, cancelled and maintenance do not", () => {
    const s = reduceArena(reduceArena(IDLE, { type: "find", now: T0 }), { type: "find_ok", since: T0 });
    const banners = Object.fromEntries(SEARCH_ENDED_REASONS.map((r) => [r, reduceArena(s, { type: "search_ended", reason: r })]));
    for (const r of SEARCH_ENDED_REASONS) assert.equal(banners[r]!.state, "idle", r);
    assert.equal(banners.ended!.banner, "ended");
    assert.equal(banners.moved!.banner, "moved");
    assert.equal(banners.removed!.banner, "removed");
    assert.equal(banners.cancelled!.banner, null);
    assert.equal(banners.maintenance!.banner, null);
    assert.equal(reduceArena(IDLE, { type: "search_ended", reason: "moved" }), IDLE, "not searching: nothing to end");
    const next = reduceArena(banners.moved!, { type: "find", now: T0 + 9 });
    assert.equal(next.banner, null, "the next search clears the banner");
    assert.equal(reduceArena(banners.moved!, { type: "dismiss_banner" }).banner, null);
  });

  it("reconnect: the server lost the pool entry → re-emit, and the timer keeps the original since", () => {
    const s = reduceArena(reduceArena(IDLE, { type: "find", now: T0 }), { type: "find_ok", since: T0 + 10 });
    const me = { searching: null, inGameRef: null };
    assert.equal(needsReEmit(s, me), true);
    assert.equal(needsReEmit(s, { searching: { since: T0 + 10 }, inGameRef: null }), false, "the pool still has it");
    assert.equal(needsReEmit(s, null), false, "not a participant");
    assert.equal(needsReEmit(IDLE, me), false);
    // watch_sync with an empty pool does not drop the local search (the re-emit follows)…
    const synced = reduceArena(s, { type: "watch_sync", me });
    assert.equal(synced.state, "searching");
    // …and the re-emit's ack keeps the first since
    const reEmitted = reduceArena(synced, { type: "find_ok", since: T0 + 95_000, keepSince: true });
    assert.equal(reEmitted.since, T0 + 10);
  });

  it("watch_sync adopts the server's view: another tab's search, a running game, or no participation", () => {
    const fromOtherTab = reduceArena(IDLE, { type: "watch_sync", me: { searching: { since: T0 - 30_000 }, inGameRef: null } });
    assert.deepEqual([fromOtherTab.state, fromOtherTab.since], ["searching", T0 - 30_000]);
    const playing = reduceArena(IDLE, { type: "watch_sync", me: { searching: null, inGameRef: TOURNAMENT_GAME_REF } });
    assert.deepEqual([playing.state, playing.gameRef], ["in_game", TOURNAMENT_GAME_REF]);
    assert.deepEqual(reduceArena(playing, { type: "watch_sync", me: { searching: null, inGameRef: null } }), IDLE, "the game ended while away");
    const s = reduceArena(IDLE, { type: "find", now: T0 });
    assert.deepEqual(reduceArena(s, { type: "watch_sync", me: null }), IDLE, "not a participant: no search");
  });
});

describe("auto-navigation (O12-2)", () => {
  const m = reduceArena(IDLE, paired(T0));
  it("navigates once the 5 s are up, only when this tab is visible and on the arena", () => {
    assert.equal(shouldAutoNavigate(m, { now: T0 + 4_999, visible: true, onArena: true }), false);
    assert.equal(shouldAutoNavigate(m, { now: T0 + 5_000, visible: true, onArena: true }), true);
    assert.equal(shouldAutoNavigate(m, { now: T0 + 9_000, visible: false, onArena: true }), false, "hidden tab: the toast instead");
    assert.equal(shouldAutoNavigate(m, { now: T0 + 9_000, visible: true, onArena: false }), false, "another page: the toast instead");
    assert.equal(shouldAutoNavigate(IDLE, { now: T0 + 9_000, visible: true, onArena: true }), false);
  });
  it("the countdown", () => {
    assert.equal(matchedCountdownMs(m, T0 + 1_500), 3_500);
    assert.equal(matchedCountdownMs(m, T0 + 60_000), 0);
  });
});

describe("the tab store", () => {
  beforeEach(() => useArenaStore.getState().reset());

  it("keeps one entry per slug and only re-renders on change", () => {
    const other = "tal-attack-night-x4p";
    dispatchArena(TOURNAMENT_SLUG, { type: "find", now: T0 });
    assert.equal(arenaEntry(TOURNAMENT_SLUG).state, "searching");
    assert.equal(arenaEntry(other).state, "idle");
    assert.equal(searchingSlug(), TOURNAMENT_SLUG);
    const before = useArenaStore.getState().bySlug;
    dispatchArena(other, { type: "cancel" });
    assert.equal(useArenaStore.getState().bySlug, before, "a no-op transition does not touch the store");
    dispatchArena(TOURNAMENT_SLUG, { type: "cancel" });
    assert.equal(searchingSlug(), null);
  });
});
