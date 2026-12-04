// Learn events (phase-08 plan §10.1, TST X6): the public catalogues (legends, legend positions, openings, the guides),
// legend practice, lessons, the opening drill and the lesson slots. "C" events are sent by the client (consent-gated
// after P11), "S" events by the web server in `after()` (posthog-node, authoritative).
//
// Closed property sets. Never a FEN, a PGN, free text, the search query (only its length), a name, or a legend move's
// SAN or UCI: the spoiler rule applies to analytics too (plan §11). Slugs are catalogue keys, not user content.
// Reused events are NOT redefined here: `bot_game_started` (P2, P8 props in events/game.ts), `legend_compare_opened`
// (P3), `engine_init` (P2) and `train_session_started` (P5, `kind: "openings"` from WP-8).
import { z } from "zod";
import { catalogSlug } from "../catalog-slug";

export const LEARN_VISITORS = ["out", "none", "lapsed", "member"] as const;
export const LEGEND_ENTRY_SOURCES = ["catalogue", "detail", "legend", "next", "home", "onboarding", "lesson", "playhub"] as const;
/** D8-11: where a lesson was opened from. */
export const LESSON_FROM = ["legend", "guide", "train", "plan", "home", "summary", "bank", "weakness"] as const;
export const LESSON_SLOTS = ["hub_row", "plan_step", "summary", "bank_caughtup", "weakness"] as const;
export const OPENING_SEARCH_KINDS = ["eco", "moves", "name"] as const;
export const ECO_FAMILIES = ["a", "b", "c", "d", "e"] as const;

const count = (max = 10_000) => z.number().int().min(0).max(max);
/** A published catalogue slug (position, lesson, opening, legend): never free text (catalog-slug.ts). */
const slug = catalogSlug(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 100);
const visitor = z.enum(LEARN_VISITORS);
const seconds = count(86_400);
const stars = z.number().int().min(0).max(3);
const checkpointResult = z.enum(["first_try", "after_wrong", "hint", "shown"]);

export const learnClientEvents = {
  // ── S1 legend positions catalogue ──
  /** Once per page view. */
  legend_catalogue_viewed: z.object({ count: count(500), visitor }).strict(),
  /** Debounced 1 s. */
  legend_catalogue_filtered: z.object({ themes_count: count(20), results: count(500) }).strict(),
  legend_position_selected: z.object({ slug, source: z.enum(LEGEND_ENTRY_SOURCES) }).strict(),
  /** The funnel from SEO to trial. */
  legend_cta_clicked: z
    .object({ surface: z.enum(["catalogue", "detail", "legend_detail", "guide"]), visitor, slug: slug.nullable() })
    .strict(),
  /** The member CTA shown to a non-member. */
  learn_paywall_hit: z.object({ surface: z.enum(["play", "lesson", "drill_save"]), visitor }).strict(),
  // ── S5/S6 legends ──
  /** Debounced 800 ms. The query length only, never the text. */
  legends_searched: z.object({ q_len: count(64), results: count(60) }).strict(),
  legends_filtered: z.object({ era: z.enum(["all", "romantic", "classical", "soviet", "modern"]) }).strict(),
  legend_viewed: z
    .object({ slug, visitor, lessons_count: count(50), positions_count: count(500), living: z.boolean() })
    .strict(),
  // ── S7/S8 lessons (client side) ──
  /** Sampled 10 % (100 % under the test sink). */
  learn_lesson_story_toggled: z.object({ slug, open: z.boolean() }).strict(),
  /** Sampled 10 % (100 % under the test sink). */
  learn_lesson_speed_changed: z.object({ slug, speed: z.union([z.literal(1), z.literal(1.5), z.literal(2)]) }).strict(),
  learn_lesson_complete_viewed: z.object({ slug, stars, has_next: z.boolean(), milestone: z.boolean() }).strict(),
  learn_lesson_next_clicked: z.object({ slug, target_order: z.enum(["legend", "path"]) }).strict(),
  learn_lesson_replay_clicked: z.object({ slug }).strict(),
  learn_lesson_play_it_out_clicked: z.object({ slug }).strict(),
  // ── S9/S10/S11 openings ──
  /** Debounced. The query length and kind only. */
  openings_searched: z
    .object({ q_len: count(64), kind: z.enum(OPENING_SEARCH_KINDS), family: z.enum(ECO_FAMILIES).nullable(), results: count(48) })
    .strict(),
  openings_family_selected: z.object({ family: z.enum(ECO_FAMILIES) }).strict(),
  opening_viewed: z.object({ slug, has_notes: z.boolean(), visitor }).strict(),
  /** Once per view. */
  opening_line_played: z.object({ slug, mode: z.enum(["step", "auto"]) }).strict(),
  opening_drill_started: z.object({ slug, visitor, surface: z.enum(["guide", "drill_page", "runner"]) }).strict(),
  opening_drill_completed: z
    .object({ slug, mistakes_count: count(50), hints_count: count(20), duration_s: seconds, visitor })
    .strict(),
  // ── S11/S12 guides ──
  guide_viewed: z.object({ guide: z.enum(["legends", "openings"]) }).strict(),
  guide_cta_clicked: z
    .object({ guide: z.enum(["legends", "openings"]), target: z.enum(["play", "lesson", "drill", "catalogue", "pricing", "signup"]) })
    .strict(),
} as const;

export const learnServerEvents = {
  // ── Legend practice (PLAY-1 / PLAY-4) ──
  legend_practice_started: z
    .object({
      slug,
      color: z.enum(["hero", "opposite"]),
      bot_elo: z.number().int().min(400).max(2_200),
      tc_initial_s: count(10_800),
      tc_increment_s: count(180),
      series_no: z.number().int().min(1).max(10_000),
      reason: z.enum(["new", "rematch", "restart", "next"]),
      entry: z.enum(LEGEND_ENTRY_SOURCES),
      study_s: count(120),
    })
    .strict(),
  legend_practice_completed: z
    .object({
      slug,
      outcome: z.enum(["win", "loss", "draw"]),
      // EndMethod of @repo/contracts/socket/game (snake_case).
      method: z.string().regex(/^[a-z][a-z_]{0,31}$/),
      plies: count(),
      found_legend_move: z.boolean().nullable(),
      assist_hints_count: count(),
      assist_undos_count: count(),
      duration_s: seconds,
      series_no: z.number().int().min(1).max(10_000),
    })
    .strict(),
  legend_practice_aborted: z.object({ slug, reason: z.enum(["restart"]), plies: count() }).strict(),
  // ── Lessons (LRN-2) ──
  learn_lesson_started: z.object({ slug, resume: z.boolean(), from: z.enum(LESSON_FROM), attempt_no: count(10_000) }).strict(),
  learn_lesson_checkpoint: z.object({ slug, ply: count(600), result: checkpointResult }).strict(),
  learn_lesson_completed: z
    .object({
      slug,
      stars: z.number().int().min(1).max(3),
      best_stars: stars,
      hints_count: count(20),
      shown_count: count(20),
      first_try_count: count(20),
      duration_s: seconds,
      attempts: count(),
    })
    .strict(),
  /** Sampled 1 per user per day, in the slot provider (measures C-05/C-06/C-07 reach). */
  learn_lesson_slot_shown: z.object({ slot: z.enum(LESSON_SLOTS), slug, theme_matched: z.boolean() }).strict(),
  // ── Opening deck (LRN-3) ──
  opening_card_saved: z
    .object({ slug, created: z.boolean(), rescheduled: z.boolean(), grade: z.enum(["good", "hard"]) })
    .strict(),
} as const;

export const learnEvents = { ...learnClientEvents, ...learnServerEvents } as const;
