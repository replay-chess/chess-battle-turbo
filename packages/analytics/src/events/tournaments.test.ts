// Tournament and arena events (phase-12 plan §10.1): every event registered once with a closed property set (extra
// keys refused), the server rows gated by the stored consent, names `area_object_action` with the arena prefix, no
// free-text or personal property anywhere (PII walk over realistic payloads), and the enums it repeats equal the wire
// contracts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  TOURNAMENT_JOIN_STATES,
  TOURNAMENT_LIST_TABS,
  TOURNAMENT_PHASES,
} from "../../../contracts/src/http/tournaments.plain";
import { SEARCH_ENDED_REASONS, TOURNAMENT_CANCEL_REASONS } from "../../../contracts/src/socket/tournament";
import { CONSENT_EXEMPT, EVENTS, SERVER_EVENTS, parseEvent } from "../index";
import { FORBIDDEN_PROPERTY_NAMES, findPii } from "../pii";
import {
  ARENA_SEARCH_ENDED_REASONS,
  TOURNAMENT_EVENT_CANCEL_REASONS,
  TOURNAMENT_EVENT_JOIN_STATES,
  TOURNAMENT_EVENT_PHASES,
  TOURNAMENT_EVENT_TABS,
  tournamentsClientEvents,
  tournamentsEvents,
  tournamentsServerEvents,
} from "./tournaments";

const SERVER = ["tournament_joined", "tournament_started", "tournament_cancelled", "tournament_finished", "tournament_finalized"];
const CLIENT = [
  "tournaments_viewed", "tournament_selected", "tournament_cta_clicked", "tournament_invite_paste_opened",
  "tournament_invite_opened", "tournament_join_clicked", "tournament_join_failed", "tournament_invite_paywall_clicked",
  "tournament_lobby_viewed", "tournament_invite_copied", "tournament_left", "tournament_arena_viewed",
  "arena_find_match_clicked", "arena_paired", "arena_search_cancelled", "arena_search_ended",
  "tournament_top_board_watch_clicked", "tournament_late_join_clicked", "tournament_game_finished",
  "tournament_results_viewed", "tournament_review_games_clicked", "tournament_next_clicked",
];

const SLUG = "sunday-fischer-cup-7q2";
/** One realistic payload per event (the boards' Sunday Fischer Cup, 31 players, a blitz 5+3 arena). */
const SAMPLES: Record<string, Record<string, unknown>> = {
  tournaments_viewed: { tab: "live", count: 3, signed_in: true, device: "desktop", member_state: "active" },
  tournament_selected: { slug: SLUG, phase: "lobby" },
  tournament_cta_clicked: { cta: "open_lobby", phase: "lobby" },
  tournament_invite_paste_opened: {},
  tournament_invite_opened: { state: "starting_soon", signed_in: false, entitled: false, has_inviter: true, device: "phone" },
  tournament_join_clicked: { from: "invite" },
  tournament_join_failed: { code: "paywall" },
  tournament_invite_paywall_clicked: { variant: "trial" },
  tournament_lobby_viewed: { joined: true, host: false, seconds_to_start: 412 },
  tournament_invite_copied: { from: "lobby" },
  tournament_left: { from: "lobby" },
  tournament_arena_viewed: { participant: true, phase: "live" },
  arena_find_match_clicked: { from_game_over: true },
  arena_paired: { wait_ms: 3_412, rating_gap: 87 },
  arena_search_cancelled: { wait_ms: 41_000 },
  arena_search_ended: { reason: "moved" },
  tournament_top_board_watch_clicked: {},
  tournament_late_join_clicked: { minutes_left: 23 },
  tournament_game_finished: { points_awarded: 4, fire: true, rank: 3, of: 31 },
  tournament_results_viewed: { placed: true, rank: 3, pending_analyses: 2 },
  tournament_review_games_clicked: {},
  tournament_next_clicked: {},
  tournament_joined: { slug: SLUG, via: "invite", late_entry: false, players_after: 31, visibility: "invite" },
  tournament_started: { slug: SLUG, players: 31, by: "schedule", delayed: false, seconds_early: 0 },
  tournament_cancelled: { slug: SLUG, reason: "not_enough_players", players: 1 },
  tournament_finished: { slug: SLUG, rank: 3, of: 31, games: 14, score: 23 },
  tournament_finalized: { slug: SLUG, players: 31, games: 112, forced: false, duration_min: 62 },
};

describe("tournament events (§10.1)", () => {
  it("registers exactly the plan's events, split into client and server", () => {
    assert.deepEqual(Object.keys(tournamentsClientEvents).sort(), [...CLIENT].sort());
    assert.deepEqual(Object.keys(tournamentsServerEvents).sort(), [...SERVER].sort());
    for (const name of Object.keys(tournamentsEvents)) assert.ok(Object.hasOwn(EVENTS, name), name);
  });

  it("server events are classified as such and none goes out without the stored consent", () => {
    for (const name of SERVER) assert.equal(SERVER_EVENTS.has(name), true, name);
    for (const name of CLIENT) assert.equal(SERVER_EVENTS.has(name), false, name);
    for (const name of [...SERVER, ...CLIENT]) assert.equal(CONSENT_EXEMPT.has(name), false, name);
  });

  it("names are area_object_action; the arena names never reuse P9's quick-match names", () => {
    for (const name of Object.keys(tournamentsEvents)) assert.match(name, /^[a-z]+(_[a-z]+){1,4}$/, name);
    for (const name of Object.keys(tournamentsEvents)) {
      assert.equal(name === "match_found" || name.startsWith("find_match"), false, name);
    }
  });

  it("every sample parses, extra keys are refused, and no sample holds PII", () => {
    for (const [name, props] of Object.entries(SAMPLES)) {
      assert.deepEqual(parseEvent(name, props), { ok: true }, name);
      assert.equal(parseEvent(name, { ...props, extra: 1 }).ok, false, `${name} must be strict`);
      assert.deepEqual(findPii(props, ["Vera Bogdanova", "vera_b", "Sunday Fischer Cup", "7Q2KX9MD"]), [], name);
    }
    assert.deepEqual(Object.keys(SAMPLES).sort(), [...CLIENT, ...SERVER].sort());
  });

  it("declares no forbidden or free-text property, and the slug is a kebab id (a name never fits)", () => {
    for (const [name, schema] of Object.entries(tournamentsEvents)) {
      for (const prop of Object.keys(schema.shape)) {
        assert.equal((FORBIDDEN_PROPERTY_NAMES as readonly string[]).includes(prop), false, `${name}.${prop}`);
      }
    }
    assert.equal(parseEvent("tournament_selected", { slug: "Sunday Fischer Cup", phase: "live" }).ok, false);
    assert.equal(parseEvent("tournament_cancelled", { slug: SLUG, reason: "Venue double-booked", players: 4 }).ok, false);
    assert.equal(parseEvent("tournament_join_failed", { code: "some_new_code" }).ok, false);
  });

  it("the enums it repeats equal the wire contracts", () => {
    assert.deepEqual([...TOURNAMENT_EVENT_PHASES], [...TOURNAMENT_PHASES]);
    assert.deepEqual([...TOURNAMENT_EVENT_TABS], [...TOURNAMENT_LIST_TABS]);
    assert.deepEqual([...TOURNAMENT_EVENT_JOIN_STATES], [...TOURNAMENT_JOIN_STATES]);
    assert.deepEqual([...ARENA_SEARCH_ENDED_REASONS], [...SEARCH_ENDED_REASONS]);
    assert.deepEqual([...TOURNAMENT_EVENT_CANCEL_REASONS], [...TOURNAMENT_CANCEL_REASONS]);
  });
});
