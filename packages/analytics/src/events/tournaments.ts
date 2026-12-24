// Tournament and arena events (phase-12 plan §10.1). Names are `area_object_action`; P9 owns `match_found` and the
// quick-match `find_match_*` names, so the arena events are prefixed `arena_` (CS R-18). Closed property sets: phases,
// tabs, states, codes, counts, booleans, and the tournament's public slug (a kebab id an admin chose, the same one the
// URL shows). Never a username, a display name, a tournament name, an invite code or tag, a FEN or free text: a
// cancellation's admin note stays in the database, the event carries a reason code.
//
// Server events (the plan's "(server)" rows) are sent with posthog-node from `after()` on the web with `distinct_id` =
// the viewer's ref (architecture X14), only when the account's stored consent allows analytics (../consent-exempt.ts).
// Client events wait for the browser's consent (P11) and may carry the plan's common `device` and `member_state` (optional, as P10's).
import { z } from "zod";
import { ACCOUNT_DEVICES, ACCOUNT_MEMBER_STATES } from "./account";

/** = TOURNAMENT_PHASES of @repo/contracts/http/tournaments.plain (drift-tested). */
export const TOURNAMENT_EVENT_PHASES = ["upcoming", "lobby", "live", "finishing", "finished", "cancelled"] as const;
/** = TOURNAMENT_LIST_TABS (drift-tested). */
export const TOURNAMENT_EVENT_TABS = ["live", "upcoming", "finished"] as const;
/** = TOURNAMENT_JOIN_STATES (drift-tested). */
export const TOURNAMENT_EVENT_JOIN_STATES = ["open", "starting_soon", "late_entry", "closed", "full", "cancelled"] as const;
/** = SEARCH_ENDED_REASONS of @repo/contracts/socket/tournament (drift-tested). */
export const ARENA_SEARCH_ENDED_REASONS = ["ended", "cancelled", "removed", "moved", "maintenance"] as const;
/** = TOURNAMENT_CANCEL_REASONS (drift-tested). */
export const TOURNAMENT_EVENT_CANCEL_REASONS = ["not_enough_players", "admin", "stale"] as const;
export const TOURNAMENT_CTAS = ["enter_arena", "open_lobby", "join", "see_results", "watch", "renew"] as const;
export const TOURNAMENT_JOIN_FROM = ["invite", "lobby", "arena_late", "list"] as const;
export const TOURNAMENT_JOIN_FAILURES = ["tournament_full", "registration_closed", "invite_required", "paywall", "maintenance", "error"] as const;
export const TOURNAMENT_PAYWALL_VARIANTS = ["renew", "trial"] as const;
export const TOURNAMENT_COPY_FROM = ["lobby", "admin"] as const;
export const TOURNAMENT_LEFT_FROM = ["lobby", "arena"] as const;
export const TOURNAMENT_STARTED_BY = ["schedule", "host", "admin"] as const;
export const TOURNAMENT_VISIBILITY_VALUES = ["public", "invite"] as const;

const count = (max: number) => z.number().int().min(0).max(max);
/** The tournament's public slug (`tournaments.slug`, a kebab id; never the name). */
const slug = z.string().max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const phase = z.enum(TOURNAMENT_EVENT_PHASES);
const players = count(256);
const rank = z.number().int().min(1).max(256);
const ms = count(24 * 60 * 60 * 1000);

const common = {
  device: z.enum(ACCOUNT_DEVICES).optional(),
  member_state: z.enum(ACCOUNT_MEMBER_STATES).optional(),
};
const ev = <S extends z.ZodRawShape>(shape: S) => z.object({ ...common, ...shape }).strict();
/** Server events: no device or member state (the sender is the web, not a browser). */
const sv = <S extends z.ZodRawShape>(shape: S) => z.object(shape).strict();

export const tournamentsClientEvents = {
  // ── List (§4.1) ──────────────────────────────────────────────────────────────────────────────────────────────────
  tournaments_viewed: ev({ tab: z.enum(TOURNAMENT_EVENT_TABS), count: count(1_000), signed_in: z.boolean() }),
  tournament_selected: ev({ slug, phase }),
  tournament_cta_clicked: ev({ cta: z.enum(TOURNAMENT_CTAS), phase }),
  tournament_invite_paste_opened: ev({}),
  // ── Join (§4.2) ──────────────────────────────────────────────────────────────────────────────────────────────────
  tournament_invite_opened: ev({
    state: z.enum(TOURNAMENT_EVENT_JOIN_STATES),
    signed_in: z.boolean(),
    entitled: z.boolean(),
    has_inviter: z.boolean(),
  }),
  tournament_join_clicked: ev({ from: z.enum(TOURNAMENT_JOIN_FROM) }),
  tournament_join_failed: ev({ code: z.enum(TOURNAMENT_JOIN_FAILURES) }),
  tournament_invite_paywall_clicked: ev({ variant: z.enum(TOURNAMENT_PAYWALL_VARIANTS) }),
  // ── Lobby and arena (§4.3, §4.4) ─────────────────────────────────────────────────────────────────────────────────
  /** `seconds_to_start` is negative once the start has passed (the lobby waits for the scheduler). */
  tournament_lobby_viewed: ev({ joined: z.boolean(), host: z.boolean(), seconds_to_start: z.number().int().min(-86_400).max(60 * 86_400) }),
  tournament_invite_copied: ev({ from: z.enum(TOURNAMENT_COPY_FROM) }),
  tournament_left: ev({ from: z.enum(TOURNAMENT_LEFT_FROM) }),
  tournament_arena_viewed: ev({ participant: z.boolean(), phase }),
  arena_find_match_clicked: ev({ from_game_over: z.boolean() }),
  arena_paired: ev({ wait_ms: ms, rating_gap: count(4_000) }),
  arena_search_cancelled: ev({ wait_ms: ms }),
  arena_search_ended: ev({ reason: z.enum(ARENA_SEARCH_ENDED_REASONS) }),
  tournament_top_board_watch_clicked: ev({}),
  tournament_late_join_clicked: ev({ minutes_left: count(240) }),
  // ── Game over and results (§4.7, §4.8) ───────────────────────────────────────────────────────────────────────────
  tournament_game_finished: ev({ points_awarded: count(4), fire: z.boolean(), rank: rank.nullable(), of: players }),
  tournament_results_viewed: ev({ placed: z.boolean(), rank: rank.nullable(), pending_analyses: count(200) }),
  tournament_review_games_clicked: ev({}),
  tournament_next_clicked: ev({}),
} as const;

export const tournamentsServerEvents = {
  /** TOU-4a success. `late_entry`: joined while live. */
  tournament_joined: sv({
    slug,
    via: z.enum(TOURNAMENT_JOIN_FROM),
    late_entry: z.boolean(),
    players_after: players,
    visibility: z.enum(TOURNAMENT_VISIBILITY_VALUES),
  }),
  /** INT-11a / TOU-9a. `seconds_early` > 0 when a host or admin started before `startsAt`. */
  tournament_started: sv({
    slug,
    players,
    by: z.enum(TOURNAMENT_STARTED_BY),
    delayed: z.boolean(),
    seconds_early: count(60 * 86_400),
  }),
  /** INT-11a (`not_enough_players`), ADM-8e (`admin`), the daily backstop (`stale`). Never the admin's note. */
  tournament_cancelled: sv({ slug, reason: z.enum(TOURNAMENT_EVENT_CANCEL_REASONS), players }),
  /** INT-11b, one per participant who played (`distinct_id` = that participant's ref). */
  tournament_finished: sv({ slug, rank, of: players, games: count(500), score: count(2_000) }),
  /** INT-11b, once. */
  tournament_finalized: sv({ slug, players, games: count(20_000), forced: z.boolean(), duration_min: count(24 * 60) }),
} as const;

export const tournamentsEvents = { ...tournamentsClientEvents, ...tournamentsServerEvents } as const;
