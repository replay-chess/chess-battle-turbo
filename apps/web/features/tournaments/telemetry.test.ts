// The tournament telemetry helpers (phase-12 plan §10.1; regression: arena-telemetry-missing, QA). The screens sent
// none of the §10.1 client events except the game-over two: `waitMs` clamps the waits the arena events carry, and every
// property the screens build parses with the registry's schema (no name, no code, no free text).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tournamentsClientEvents } from "@repo/analytics";
import { waitMs } from "./telemetry";

describe("waitMs", () => {
  it("is the elapsed time, clamped to 0…24 h, 0 without a start", () => {
    assert.equal(waitMs(1_000, 4_250), 3_250);
    assert.equal(waitMs(5_000, 4_000), 0);
    assert.equal(waitMs(null, 4_000), 0);
    assert.equal(waitMs(Number.NaN, 4_000), 0);
    assert.equal(waitMs(0, 48 * 3_600_000), 24 * 3_600_000);
  });
});

describe("the screens' event properties parse with the registry", () => {
  const cases: [keyof typeof tournamentsClientEvents, Record<string, unknown>][] = [
    ["tournaments_viewed", { tab: "live", count: 3, signed_in: true }],
    ["tournament_selected", { slug: "friday-opera-arena-txc", phase: "live" }],
    ["tournament_cta_clicked", { cta: "enter_arena", phase: "live" }],
    ["tournament_cta_clicked", { cta: "renew", phase: "upcoming" }],
    ["tournament_invite_paste_opened", {}],
    ["tournament_invite_opened", { state: "open", signed_in: true, entitled: false, has_inviter: true }],
    ["tournament_join_clicked", { from: "invite" }],
    ["tournament_join_failed", { code: "tournament_full" }],
    ["tournament_invite_paywall_clicked", { variant: "trial" }],
    ["tournament_lobby_viewed", { joined: true, host: false, seconds_to_start: -12 }],
    ["tournament_invite_copied", { from: "lobby" }],
    ["tournament_left", { from: "lobby" }],
    ["tournament_arena_viewed", { participant: false, phase: "finishing" }],
    ["arena_find_match_clicked", { from_game_over: false }],
    ["arena_paired", { wait_ms: waitMs(1_000, 3_400), rating_gap: 0 }],
    ["arena_search_cancelled", { wait_ms: 0 }],
    ["arena_search_ended", { reason: "moved" }],
    ["tournament_top_board_watch_clicked", {}],
    ["tournament_late_join_clicked", { minutes_left: 18 }],
    ["tournament_results_viewed", { placed: true, rank: 2, pending_analyses: 0 }],
    ["tournament_review_games_clicked", {}],
    ["tournament_next_clicked", {}],
  ];
  for (const [name, props] of cases) {
    it(`${name} ${JSON.stringify(props)}`, () => {
      const r = tournamentsClientEvents[name].safeParse(props);
      assert.ok(r.success, r.success ? "" : JSON.stringify(r.error.issues));
    });
  }
  it("a tournament name or an invite code is refused", () => {
    assert.equal(tournamentsClientEvents.tournament_selected.safeParse({ slug: "Friday Opera Arena", phase: "live" }).success, false);
    assert.equal(tournamentsClientEvents.tournament_join_clicked.safeParse({ from: "invite", code: "ABCD2345" }).success, false);
  });
});
