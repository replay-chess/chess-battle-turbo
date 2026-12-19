// User-room tournament events (phase-12 plan §5.4 "Paired", "Search ended", §5.6 "Late coach notes"): frames are
// shape-checked before they reach the store or a toast link; `paired` makes the arena `matched` on the server's clock;
// `search_ended` idles the search with its banner; `analysis:done` refreshes only the results that contain the game;
// the arena page test; and the `arena_search` hold is critical (never dropped in a hidden tab).
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { tournamentEventFixtures, TOURNAMENT_GAME_REF, TOURNAMENT_SLUG } from "@repo/contracts/socket/fixtures/tournament";
import { TournamentPairedEvent, TournamentSearchEndedEvent, TournamentStartingSoonEvent } from "@repo/contracts/socket/tournament";
import { qk } from "@/lib/api/keys";
import { arenaEntry, dispatchArena, MATCHED_NAV_MS, useArenaStore } from "@/features/tournaments/arenaStore";
import { demoMyResults, DEMO_CARDS } from "@/features/tournaments/fixtures";
import { isCriticalHold } from "../connection";
import {
  handleTournamentUserEvent,
  isOnArena,
  pairedFrameOf,
  PAIRED_TOAST,
  resultsToRefresh,
  searchEndedFrameOf,
  startingSoonFrameOf,
  startingSoonToast,
  startingSoonToastId,
} from "./tournaments";

const ev = tournamentEventFixtures();
let qc: QueryClient;

beforeEach(() => {
  qc = new QueryClient();
  useArenaStore.getState().reset();
});

describe("frame checks", () => {
  it("the fixtures are valid contract payloads and pass the shape checks", () => {
    assert.ok(TournamentPairedEvent.safeParse(ev["tournament:paired"]).success);
    assert.ok(TournamentSearchEndedEvent.safeParse(ev["tournament:search_ended"]).success);
    assert.ok(TournamentStartingSoonEvent.safeParse(ev["tournament:starting_soon"]).success);
    assert.equal(pairedFrameOf(ev["tournament:paired"])?.gameRef, TOURNAMENT_GAME_REF);
    assert.equal(searchEndedFrameOf(ev["tournament:search_ended"])?.reason, "maintenance");
    assert.equal(startingSoonFrameOf(ev["tournament:starting_soon"])?.name, "Sunday Fischer Cup");
  });

  it("refuses frames whose link targets are not a game ref or a slug", () => {
    assert.equal(pairedFrameOf({ ...ev["tournament:paired"], gameRef: "../../admin" }), null);
    assert.equal(pairedFrameOf({ ...ev["tournament:paired"], slug: "Bad Slug" }), null);
    assert.equal(pairedFrameOf({ ...ev["tournament:paired"], color: "x" }), null);
    assert.equal(pairedFrameOf({ ...ev["tournament:paired"], opponent: null }), null);
    assert.equal(searchEndedFrameOf({ slug: TOURNAMENT_SLUG, reason: "nope" }), null);
    assert.equal(startingSoonFrameOf({ slug: TOURNAMENT_SLUG, name: "  ", startsAt: 1 }), null);
    assert.equal(pairedFrameOf("x"), null);
  });
});

describe("handleTournamentUserEvent", () => {
  it("paired → matched, counting down from the server's `at`", () => {
    const f = handleTournamentUserEvent("tournament:paired", ev["tournament:paired"], { qc, now: 1 });
    assert.ok(f);
    const e = arenaEntry(TOURNAMENT_SLUG);
    assert.equal(e.state, "matched");
    assert.equal(e.autoNavAt, ev["tournament:paired"].at + MATCHED_NAV_MS);
    assert.equal(e.color, "w");
  });

  it("search_ended → idle with the reason's banner", () => {
    dispatchArena(TOURNAMENT_SLUG, { type: "find", now: 1 });
    handleTournamentUserEvent("tournament:search_ended", { slug: TOURNAMENT_SLUG, reason: "moved", at: 2 }, { qc, now: 3 });
    assert.deepEqual([arenaEntry(TOURNAMENT_SLUG).state, arenaEntry(TOURNAMENT_SLUG).banner], ["idle", "moved"]);
  });

  it("analysis:done refreshes only the results that hold the game", () => {
    const mine = demoMyResults("pending");
    qc.setQueryData(qk.tournaments.resultsMe(DEMO_CARDS.kasparov.slug), mine);
    qc.setQueryData(qk.tournaments.resultsMe(DEMO_CARDS.morphy.slug), demoMyResults("no_games"));
    qc.setQueryData(qk.tournaments.results(DEMO_CARDS.kasparov.slug), { not: "my results" });
    const game = mine.rows[2]!.gameRef;
    assert.deepEqual(resultsToRefresh(qc, game), [DEMO_CARDS.kasparov.slug]);
    handleTournamentUserEvent("analysis:done", { v: 1, gameRef: game }, { qc, now: 1 });
    assert.equal(qc.getQueryState(qk.tournaments.resultsMe(DEMO_CARDS.kasparov.slug))?.isInvalidated, true);
    assert.equal(qc.getQueryState(qk.tournaments.resultsMe(DEMO_CARDS.morphy.slug))?.isInvalidated, false);
    assert.equal(handleTournamentUserEvent("analysis:done", { gameRef: "nope" }, { qc, now: 1 }), null);
  });
});

describe("helpers", () => {
  it("isOnArena matches /t/<slug> only", () => {
    assert.equal(isOnArena(`/t/${TOURNAMENT_SLUG}`, TOURNAMENT_SLUG), true);
    assert.equal(isOnArena(`/t/${TOURNAMENT_SLUG}/`, TOURNAMENT_SLUG), true);
    assert.equal(isOnArena(`/t/${TOURNAMENT_SLUG}/results`, TOURNAMENT_SLUG), false);
    assert.equal(isOnArena(`/game/${TOURNAMENT_GAME_REF}`, TOURNAMENT_SLUG), false);
    assert.equal(isOnArena(null, TOURNAMENT_SLUG), false);
  });

  it("copy and the critical hold", () => {
    assert.equal(PAIRED_TOAST, "Your tournament game is ready");
    assert.equal(startingSoonToast("Sunday Fischer Cup"), "Sunday Fischer Cup starts in 5 minutes");
    // One reminder per tournament and start time: a moved start reminds again, a repeated frame does not.
    assert.equal(startingSoonToastId("sunday-cup", 1000), startingSoonToastId("sunday-cup", 1000));
    assert.notEqual(startingSoonToastId("sunday-cup", 1000), startingSoonToastId("sunday-cup", 2000));
    assert.notEqual(startingSoonToastId("sunday-cup", 1000), startingSoonToastId("friday-arena", 1000));
    assert.equal(isCriticalHold("arena_search"), true, "a hidden tab keeps its place in the pool");
    for (const h of ["game", "queue", "activation"] as const) assert.equal(isCriticalHold(h), true);
    for (const h of ["user", "lobby", "review"] as const) assert.equal(isCriticalHold(h), false);
  });
});
