import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EVENTS, parseEvent } from "../index";
import { learnClientEvents, learnEvents, learnServerEvents } from "./learn";

/** One valid sample per event (phase-08 plan §10.1). */
const SAMPLES: Record<keyof typeof learnEvents, Record<string, unknown>> = {
  legend_catalogue_viewed: { count: 5, visitor: "out" },
  legend_catalogue_filtered: { themes_count: 2, results: 3 },
  legend_position_selected: { slug: "kasparov-topalov-1999", source: "catalogue" },
  legend_cta_clicked: { surface: "detail", visitor: "none", slug: "opera-game" },
  learn_paywall_hit: { surface: "drill_save", visitor: "lapsed" },
  legends_searched: { q_len: 4, results: 1 },
  legends_filtered: { era: "romantic" },
  legend_viewed: { slug: "paul-morphy", visitor: "member", lessons_count: 1, positions_count: 3, living: false },
  learn_lesson_story_toggled: { slug: "morphy-opera-game", open: true },
  learn_lesson_speed_changed: { slug: "morphy-opera-game", speed: 1.5 },
  learn_lesson_complete_viewed: { slug: "morphy-opera-game", stars: 2, has_next: false, milestone: true },
  learn_lesson_next_clicked: { slug: "morphy-opera-game", target_order: "path" },
  learn_lesson_replay_clicked: { slug: "morphy-opera-game" },
  learn_lesson_play_it_out_clicked: { slug: "morphy-opera-game" },
  openings_searched: { q_len: 3, kind: "eco", family: null, results: 12 },
  openings_family_selected: { family: "c" },
  opening_viewed: { slug: "italian-game", has_notes: true, visitor: "out" },
  opening_line_played: { slug: "italian-game", mode: "step" },
  opening_drill_started: { slug: "italian-game", visitor: "member", surface: "guide" },
  opening_drill_completed: { slug: "italian-game", mistakes_count: 1, hints_count: 0, duration_s: 42, visitor: "member" },
  guide_viewed: { guide: "legends" },
  guide_cta_clicked: { guide: "openings", target: "drill" },
  legend_practice_started: {
    slug: "kasparov-topalov-1999", color: "hero", bot_elo: 1400, tc_initial_s: 300, tc_increment_s: 3,
    series_no: 1, reason: "new", entry: "catalogue", study_s: 30,
  },
  legend_practice_completed: {
    slug: "opera-game", outcome: "win", method: "checkmate", plies: 15, found_legend_move: true,
    assist_hints_count: 0, assist_undos_count: 1, duration_s: 260, series_no: 2,
  },
  legend_practice_aborted: { slug: "opera-game", reason: "restart", plies: 4 },
  learn_lesson_started: { slug: "morphy-opera-game", resume: false, from: "legend", attempt_no: 1 },
  learn_lesson_checkpoint: { slug: "morphy-opera-game", ply: 31, result: "hint" },
  learn_lesson_completed: {
    slug: "morphy-opera-game", stars: 2, best_stars: 2, hints_count: 1, shown_count: 0, first_try_count: 2,
    duration_s: 300, attempts: 1,
  },
  learn_lesson_slot_shown: { slot: "bank_caughtup", slug: "morphy-opera-game", theme_matched: true },
  opening_card_saved: { slug: "italian-game", created: true, rescheduled: true, grade: "good" },
};

/** Keys no Learn event may declare (plan §10.1, §11: no position, no moves, no query text, no names). */
const BANNED_KEYS = ["fen", "pgn", "san", "uci", "q", "query", "name", "email", "move", "legend_move", "legend_move_san"];

describe("learn events (phase-08 §10.1)", () => {
  it("registers every event of §10.1 in the registry, client and server split", () => {
    assert.deepEqual(Object.keys(SAMPLES).sort(), Object.keys(learnEvents).sort());
    for (const name of Object.keys(learnEvents)) assert.ok(name in EVENTS, name);
    for (const name of Object.keys(learnClientEvents)) assert.ok(!(name in learnServerEvents), name);
  });

  it("every event parses with its documented shape (also through parseEvent with super properties)", () => {
    for (const [name, props] of Object.entries(SAMPLES)) {
      assert.deepEqual(parseEvent(name, { ...props, app_env: "test", $lib: "web" }), { ok: true }, name);
    }
  });

  it("no event schema declares fen, pgn, san, uci or q (and the other banned keys)", () => {
    for (const [name, schema] of Object.entries(learnEvents)) {
      for (const key of Object.keys(schema.shape)) {
        assert.ok(!BANNED_KEYS.includes(key.toLowerCase()), `${name}.${key}`);
      }
    }
  });

  it("no event accepts an extra key: a FEN, a SAN, a UCI, the query or a name is refused", () => {
    const leaks = {
      fen: "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10",
      san: "Rxd4",
      uci: "d1d4",
      q: "morphy",
      name: "Paul Morphy",
    };
    for (const [name, props] of Object.entries(SAMPLES)) {
      for (const [key, value] of Object.entries(leaks)) {
        assert.equal(learnEvents[name as keyof typeof learnEvents].safeParse({ ...props, [key]: value }).success, false, `${name}+${key}`);
      }
    }
  });

  it("slugs are catalogue keys, never free text", () => {
    assert.equal(learnEvents.legend_viewed.safeParse({ ...SAMPLES.legend_viewed, slug: "Paul Morphy" }).success, false);
    assert.equal(learnEvents.opening_viewed.safeParse({ ...SAMPLES.opening_viewed, slug: "1.e4 e5" }).success, false);
  });

  it("closed enums: visitor, entry, from, slot, grade", () => {
    assert.equal(learnEvents.legend_catalogue_viewed.safeParse({ count: 1, visitor: "guest" }).success, false);
    assert.equal(learnEvents.legend_practice_started.safeParse({ ...SAMPLES.legend_practice_started, entry: "ads" }).success, false);
    assert.equal(learnEvents.learn_lesson_started.safeParse({ ...SAMPLES.learn_lesson_started, from: "elsewhere" }).success, false);
    assert.equal(learnEvents.learn_lesson_slot_shown.safeParse({ ...SAMPLES.learn_lesson_slot_shown, slot: "sidebar" }).success, false);
    assert.equal(learnEvents.opening_card_saved.safeParse({ ...SAMPLES.opening_card_saved, grade: "again" }).success, false);
    assert.equal(learnEvents.learn_lesson_completed.safeParse({ ...SAMPLES.learn_lesson_completed, stars: 0 }).success, false);
  });
});
