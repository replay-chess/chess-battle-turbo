// Play hub, matchmaking, challenge, shared-position and rating events (phase-09 plan §10.1, §10.2). Closed property
// sets: tabs, presets, pools, states, counts and durations only. Never a FEN, a PGN, a share note, a name, an email or
// a challenge code: client events identify a challenge by `code_hash` (the first 8 hex characters of its sha256), and
// `position_slug` is a public catalogue slug. Server events go to PostHog from `after()` on the web or from
// posthog-node on the socket with `distinct_id` = the viewer's ref.
//
// The plan's common `device` and `member_state` are optional properties of every P9 event (the shared super property
// is `app_env` only, ../index.ts COMMON_PROPERTIES), so a sender that knows them sets them and the rest still parse.
import { z } from "zod";
import { catalogSlug } from "../catalog-slug";

export const PLAY_TABS = ["legend", "bot", "friend", "online"] as const;
export const PLAY_TC_PRESETS = ["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"] as const;
export const PLAY_POOLS = ["bullet", "blitz", "rapid"] as const;
export const PLAY_COLORS = ["white", "random", "black"] as const;
export const PLAY_BOT_STRENGTHS = [400, 800, 1200, 1600, 2000] as const;
export const PLAY_DEVICES = ["desktop", "ipad_l", "ipad_p", "phone"] as const;
export const PLAY_MEMBER_STATES = ["trial", "active", "past_due"] as const;
export const QUEUE_ERROR_CODES = ["timeout", "connect", "already_in_game", "rate_limited", "moved", "internal"] as const;
export const QUEUE_LEFT_OUTCOMES = ["matched", "cancelled", "timeout", "disconnected", "error"] as const;
export const CHALLENGE_PAGE_STATES = ["default", "unavailable", "already_started", "own_link", "paywalled", "logged_out"] as const;
export const SHARED_POSITION_STATES = ["default", "not_found", "paywalled", "signed_out", "owner"] as const;
export const SHARED_POSITION_SOURCES = ["review", "compare", "practice", "legend"] as const;

const tab = z.enum(PLAY_TABS);
const tc = z.enum(PLAY_TC_PRESETS);
const pool = z.enum(PLAY_POOLS);
const color = z.enum(PLAY_COLORS);
const strength = z.union([z.literal(400), z.literal(800), z.literal(1200), z.literal(1600), z.literal(2000)]);
const ms = z.number().int().min(0).max(86_400_000);
const count = (max: number) => z.number().int().min(0).max(max);
/** First 8 hex characters of sha256(code): joins a funnel without sending the bearer code itself. */
export const CODE_HASH = z.string().regex(/^[0-9a-f]{8}$/);
/** A snake_case error code (HTTP or socket); never free text. */
const code = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
/** A public practice-position slug (P8 kebab slug, or today's cuid ref). */
const slug = catalogSlug(/^[a-z0-9][a-z0-9-]{0,79}$/, 80);

const common = {
  device: z.enum(PLAY_DEVICES).optional(),
  member_state: z.enum(PLAY_MEMBER_STATES).optional(),
};
const ev = <S extends z.ZodRawShape>(shape: S) => z.object({ ...common, ...shape }).strict();

export const playClientEvents = {
  play_hub_viewed: ev({ tab, source: z.enum(["nav", "home", "game_over", "deeplink"]), has_live_game: z.boolean() }),
  play_tab_changed: ev({ from: tab, to: tab, input: z.enum(["click", "key"]) }),
  legend_search: ev({ q_len: count(80), results: count(1_000), mode: z.enum(["local", "api"]) }),
  play_cta_clicked: ev({
    tab,
    tc: tc.nullable(),
    pool: pool.nullable(),
    color: color.nullable(),
    position_mode: z.enum(["start", "legend", "shared"]).nullable(),
    strength: strength.nullable(),
    rated: z.boolean().nullable(),
    position_slug: slug.nullable(),
  }),
  play_create_failed: ev({ tab, code }),
  bot_strength_changed: ev({ from: strength, to: strength, surface: z.enum(["hub"]) }),
  queue_joined: ev({
    pool,
    tc,
    position_mode: z.enum(["legend", "start"]),
    color,
    /** The rating rounded down to its 100-wide bucket (1184 → 1100). */
    rating_bucket: z.number().int().min(0).max(4_000).multipleOf(100),
    provisional: z.boolean(),
    ack_ms: ms,
  }),
  queue_widened: ev({ elapsed_ms: ms }),
  queue_cancelled: ev({ elapsed_ms: ms, state: z.enum(["searching", "widened", "timeout", "error"]) }),
  queue_timeout: ev({ pool, tc }),
  queue_fallback_bot: ev({ pool, position_mode: z.enum(["legend", "start"]), bot_elo: z.number().int().min(400).max(3_200) }),
  queue_error: ev({ code: z.enum(QUEUE_ERROR_CODES) }),
  match_found_viewed: ev({ wait_ms: ms, rated: z.boolean(), pool, rating_gap: count(4_000) }),
  match_go_clicked_early: ev({ remaining_ms: ms }),
  challenge_created: ev({
    start_from: z.enum(["start", "legend", "shared"]),
    tc,
    color,
    rated_requested: z.boolean(),
    rated: z.boolean(),
  }),
  challenge_link_copied: ev({}),
  challenge_shared: ev({ method: z.enum(["native"]) }),
  challenge_cancelled: ev({ elapsed_ms: ms }),
  challenge_expired_seen: ev({}),
  challenge_viewed: ev({ signed_in: z.boolean(), member: z.boolean(), state: z.enum(CHALLENGE_PAGE_STATES), code_hash: CODE_HASH }),
  challenge_accept_clicked: ev({ code_hash: CODE_HASH }),
  challenge_declined: ev({ code_hash: CODE_HASH }),
  challenge_signin_clicked: ev({ code_hash: CODE_HASH }),
  challenge_trial_clicked: ev({ code_hash: CODE_HASH }),
  challenge_watch_clicked: ev({ code_hash: CODE_HASH }),
  shared_position_created: ev({ from: z.enum(SHARED_POSITION_SOURCES), has_note: z.boolean() }),
  shared_position_viewed: ev({ signed_in: z.boolean(), member: z.boolean(), is_owner: z.boolean(), state: z.enum(SHARED_POSITION_STATES) }),
  shared_position_play: ev({ mode: z.enum(["friend", "bot"]) }),
  shared_position_revoked: ev({}),
} as const;

/**
 * Server events (§10.2): the socket sends `queue_matched`, `queue_no_show`, `game_created` (queue), `rating_changed`
 * (one per player, from the finish) and `ratings_repaired`; the web sends `game_created` (CHL-3), `challenge_accepted`
 * and `play_hub_rendered` from `after()`. Server events are the source of the SLOs (§9.7).
 */
export const playServerEvents = {
  queue_matched: ev({
    pool,
    tc,
    position_mode: z.enum(["legend", "start"]),
    wait_ms_a: ms,
    wait_ms_b: ms,
    rating_gap: count(4_000),
    widened: z.boolean(),
    rated: z.boolean(),
  }),
  queue_no_show: ev({ pool }),
  /**
   * fix-r28: the socket accepted a new search (never a resumed one: a reconnect, another tab or `since`). One per
   * search, so `queue_joined_server` → `queue_left_server` is the server-side queue funnel.
   */
  queue_joined_server: ev({
    pool,
    tc,
    position_mode: z.enum(["legend", "start"]).optional(),
    rating_bucket: z.number().int().min(0).max(4_000).multipleOf(100),
    provisional: z.boolean(),
  }),
  /** fix-r28: a search ended, one per member (a pair sends two `matched`). `widen_step`: 0 = the range never widened. */
  queue_left_server: ev({
    pool,
    tc,
    outcome: z.enum(QUEUE_LEFT_OUTCOMES),
    wait_ms: ms,
    widen_step: count(100),
  }),
  game_created: ev({ mode: z.enum(["online", "friend"]), rated: z.boolean(), pool: pool.nullable(), source: z.enum(["queue", "challenge"]) }),
  challenge_accepted: ev({
    ms_since_created: ms,
    rated: z.boolean(),
    start_from: z.enum(["start", "legend", "shared"]),
    /** The accepting user was created less than an hour before (the growth loop's last step). */
    signed_up_from_link: z.boolean(),
  }),
  /** fix-r28: CHL-1 created a link (once per Idempotency-Key), from `after()`. */
  challenge_created_server: ev({ tc, rated: z.boolean() }),
  /** fix-r28: the same acceptance as `challenge_accepted`, under the link creator's ref (their link was used). */
  challenge_link_accepted: ev({ rated: z.boolean(), start_from: z.enum(["start", "legend", "shared"]), ms_since_created: ms }),
  rating_changed: ev({
    pool,
    delta: z.number().int().min(-1_000).max(1_000),
    /** The rating before, rounded down to its 100-wide bucket. */
    before_bucket: z.number().int().min(0).max(4_000).multipleOf(100),
    provisional: z.boolean(),
    games: count(1_000_000),
  }),
  /** `has_live_game` only: the live game's ref is never sent (§10.2 "hashed ref only" needs no ref at all). */
  play_hub_rendered: ev({ tab, has_live_game: z.boolean() }),
  /** The repair path of the rating guard (§8.6); it should never fire. */
  ratings_repaired: ev({ pool }),
} as const;

export const playEvents = { ...playClientEvents, ...playServerEvents } as const;

/** The person property `rating_band_<pool>` (fix-r28): the 200-wide band of a rating (1184 → 1000), clamped to 0…4000. */
export function ratingBand(rating: number): number {
  return Math.min(4_000, Math.max(0, Math.floor(rating / 200) * 200));
}

/** `rating_bucket` / `before_bucket`: the 100-wide bucket of a rating (1184 → 1100), clamped to 0…4000. */
export function ratingBucket(rating: number): number {
  return Math.min(4_000, Math.max(0, Math.floor(rating / 100) * 100));
}
