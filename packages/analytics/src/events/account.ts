// Profile, settings, notifications, account and membership events (phase-10 plan §10.1). Closed property sets: modes,
// tabs, pools, states, enums, counts and booleans only. Never an email, a username, a display name, a bio, a search
// text, a FEN or a PGN: search events carry `len`, profile edits the list of changed FIELD NAMES, reports the reason
// and two booleans. Server events (the plan's "S" column) are sent from `after()` on the web or from the worker with
// `distinct_id` = the user's ref (architecture X14) when the account's stored consent allows analytics, else not at all
// (the service events of ../service-events.ts: without the ref); client events wait for analytics consent (P11).
//
// The plan's common `device` and `member_state` are optional properties of every P10 event (the shared super property
// is `app_env` only, ../index.ts COMMON_PROPERTIES), so a sender that knows them sets them and the rest still parse.
import { z } from "zod";

export const ACCOUNT_DEVICES = ["desktop", "ipad_l", "ipad_p", "phone"] as const;
/** The membership view states (= MEMBERSHIP_VIEW_STATES of @repo/contracts/http/billing.plain; drift-tested). */
export const ACCOUNT_MEMBER_STATES = [
  "active",
  "active_yearly",
  "trial",
  "trial_cancelled",
  "cancelling",
  "switching",
  "past_due",
  "lifetime",
  "expired",
  "free",
  "paused",
] as const;
export const PROFILE_MODES = ["own", "other", "private", "guest"] as const;
export const PROFILE_TABS = ["overview", "games", "stats", "milestones"] as const;
/** = Pool of @repo/contracts/http/players (drift-tested). */
export const PROFILE_POOLS = ["bullet", "blitz", "rapid", "classical", "daily"] as const;
export const GAME_SOURCES = ["replay", "chesscom", "lichess"] as const;
/** = PROFILE_FIELDS of @repo/contracts/socket/user minus `timeZone` (edited on Training, not the profile form). */
export const PROFILE_EDIT_FIELDS = ["displayName", "avatar", "bio", "country", "visibility", "username"] as const;
export const SETTINGS_SECTIONS = ["board", "pieces", "sounds", "appearance", "training", "notifications", "account", "connected", "membership"] as const;
/** = CHANNEL_KEYS of @repo/contracts/http/notifications.plain (drift-tested). */
export const NOTIFY_CHANNEL_KEYS = ["challenge", "tournament_start", "tournament_new", "review_ready", "mistakes_due", "weekly_progress", "product_news"] as const;
/** = NOTIFICATION_KINDS (drift-tested). */
export const NOTIFY_KINDS = [
  "CHALLENGE",
  "TOURNAMENT_STARTING",
  "TOURNAMENT_NEW",
  "REVIEW_READY",
  "MISTAKES_DUE",
  "WEEKLY_PROGRESS",
  "IMPORT_DONE",
  "TRIAL_ENDING",
  "PAYMENT_FAILED",
  "PRODUCT_NEWS",
  "ACCOUNT",
  "TEST",
] as const;
export const NOTIF_ENTRIES = ["settings", "review_complete", "bank_add", "challenge"] as const;
export const REMINDER_TIME_OPTIONS = ["08:00", "13:00", "19:00", "21:30"] as const;
export const PLAYER_REPORT_REASONS = ["cheating", "abuse", "inappropriate_name", "other"] as const;
export const MEMBERSHIP_ACTIONS = [
  "switch_plan",
  "cancel",
  "resume",
  "keep_yearly",
  "pause",
  "cancel_pause",
  "resume_now",
  "update_payment",
  "portal",
  "renew",
  "start_trial",
  "get_lifetime",
  "support",
] as const;
export const SWITCH_PLANS = ["monthly", "yearly"] as const;
export const SWITCH_FROM_PLANS = ["monthly", "yearly", "lifetime"] as const;
/** = CANCEL_FEEDBACK_VALUES (drift-tested). */
export const CANCEL_REASONS = ["too_expensive", "missing_features", "switched_service", "unused", "customer_service", "low_quality", "too_complex", "other"] as const;
export const CANCEL_OFFER_SETS = ["pause", "yearly", "both", "none"] as const;
export const CANCEL_STEPS = ["offer", "trial_offer", "reason", "submitting"] as const;
export const DELETE_BLOCKERS = ["in_game", "last_admin", "hosting_tournament"] as const;
export const DELETE_SOURCES = ["user", "clerk", "admin"] as const;
export const SOUND_TESTS = ["move", "capture", "check", "low_time", "voice"] as const;

const count = (max: number) => z.number().int().min(0).max(max);
/** A snake_case error code (HTTP, socket or provider class); never free text. */
const code = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
/** A leaf path inside one settings section (`theme`, `channels.mistakes_due.push`): key names only, never values. */
const leafKey = z.string().regex(/^[a-z][A-Za-z0-9_]{0,31}(\.[a-z][A-Za-z0-9_]{0,31}){0,2}$/);
const pool = z.enum(PROFILE_POOLS);
const mode = z.enum(PROFILE_MODES);
const tab = z.enum(PROFILE_TABS);
const section = z.enum(SETTINGS_SECTIONS);
const kind = z.enum(NOTIFY_KINDS);
const entry = z.enum(NOTIF_ENTRIES);
const state = z.enum(ACCOUNT_MEMBER_STATES);
const plan = z.enum(SWITCH_PLANS);
const fields = z.array(z.enum(PROFILE_EDIT_FIELDS)).max(PROFILE_EDIT_FIELDS.length);

const common = {
  device: z.enum(ACCOUNT_DEVICES).optional(),
  member_state: state.optional(),
};
const ev = <S extends z.ZodRawShape>(shape: S) => z.object({ ...common, ...shape }).strict();

export const accountClientEvents = {
  // ── Profile ──────────────────────────────────────────────────────────────────────────────────────────────────
  profile_viewed: ev({ mode, tab, online: z.boolean() }),
  profile_tab_changed: ev({ tab, mode }),
  profile_rating_pool_changed: ev({ pool }),
  profile_link_copied: ev({}),
  profile_view_as_public_clicked: ev({}),
  /** Debounced 2 s; `len` = the query's length, never the query. */
  profile_games_searched: ev({ len: count(40) }),
  profile_games_filtered: ev({ result: z.enum(["all", "win", "loss", "draw"]), sources: z.array(z.enum(GAME_SOURCES)).max(3), legendOnly: z.boolean() }),
  profile_games_bulk_mode_toggled: ev({ on: z.boolean() }),
  games_bulk_review_requested: ev({ n: count(50), queued: count(50), alreadyDone: count(50), from: z.enum(["profile", "archive"]) }),
  games_exported: ev({ n: count(2_000), all: z.boolean(), from: z.enum(["profile", "archive"]) }),
  profile_game_opened: ev({ source: z.enum(GAME_SOURCES), reviewStatus: z.enum(["none", "queued", "running", "done", "failed", "skipped"]), target: z.enum(["review", "replay"]) }),
  profile_stats_viewed: ev({ pool, own: z.boolean(), enough: z.boolean() }),
  profile_milestones_viewed: ev({ achieved: count(1_000), next: count(100) }),
  profile_challenge_clicked: ev({}),
  profile_watch_live_clicked: ev({}),
  h2h_review_clicked: ev({}),
  player_blocked: ev({}),
  player_unblocked: ev({}),
  player_reported: ev({ reason: z.enum(PLAYER_REPORT_REASONS), hasNote: z.boolean(), hasGame: z.boolean() }),
  guest_profile_cta_clicked: ev({ cta: z.enum(["trial", "signin"]) }),
  player_search_used: ev({ results: count(8) }),
  // ── Profile edit ─────────────────────────────────────────────────────────────────────────────────────────────
  profile_edit_opened: ev({ fields }),
  profile_edit_saved: ev({ fields }),
  profile_edit_failed: ev({ code }),
  avatar_upload_started: ev({}),
  avatar_upload_failed: ev({ reason: z.enum(["too_large", "type", "decode", "network"]) }),
  profile_visibility_changed: ev({ to: z.enum(["public", "private"]), from: z.enum(["edit", "account"]) }),
  // ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────
  settings_viewed: ev({ section }),
  settings_section_opened: ev({ section, from: z.enum(["list", "card", "game"]) }),
  /** One per flush: the section and the leaf KEYS that changed (never their values). */
  settings_changed: ev({ section, keys: z.array(leafKey).min(1).max(40) }),
  settings_sync_failed: ev({ attempts: count(10) }),
  /** 10 % sample. */
  prefs_synced_remote: ev({ lagMs: count(3_600_000) }),
  appearance_theme_changed: ev({ to: z.enum(["light", "dark", "system"]) }),
  sound_test_played: ev({ sound: z.enum(SOUND_TESTS) }),
  sound_unblocked: ev({}),
  // ── Notifications ────────────────────────────────────────────────────────────────────────────────────────────
  notif_prompt_shown: ev({ entry }),
  push_enable_clicked: ev({ entry }),
  push_permission_result: ev({ result: z.enum(["granted", "denied", "dismissed"]) }),
  push_test_sent: ev({}),
  notification_channel_changed: ev({ kind: z.enum(NOTIFY_CHANNEL_KEYS), channel: z.enum(["push", "email"]), on: z.boolean() }),
  reminder_time_changed: ev({ time: z.enum(REMINDER_TIME_OPTIONS) }),
  quiet_hours_toggled: ev({ on: z.boolean() }),
  // ── Account ──────────────────────────────────────────────────────────────────────────────────────────────────
  account_email_change_started: ev({}),
  account_email_changed: ev({}),
  account_email_code_failed: ev({}),
  account_password_changed: ev({ wasSet: z.boolean() }),
  username_change_started: ev({}),
  username_changed: ev({}),
  username_change_failed: ev({ reason: z.enum(["taken", "reserved", "invalid", "cooldown", "network", "error"]) }),
  account_delete_opened: ev({ blockers: z.array(z.enum(DELETE_BLOCKERS)).max(3) }),
  account_delete_confirm_matched: ev({ blockers: z.array(z.enum(DELETE_BLOCKERS)).max(3) }),
  account_delete_kept: ev({ blockers: z.array(z.enum(DELETE_BLOCKERS)).max(3) }),
  // ── Membership ───────────────────────────────────────────────────────────────────────────────────────────────
  membership_viewed: ev({ state }),
  membership_action_clicked: ev({ action: z.enum(MEMBERSHIP_ACTIONS), state }),
  payment_update_clicked: ev({}),
  billing_portal_opened: ev({}),
  invoice_downloaded: ev({}),
  plan_switch_opened: ev({ from: z.enum(SWITCH_FROM_PLANS), to: plan, trial: z.boolean() }),
  plan_switch_previewed: ev({ to: plan, amountCents: z.number().int().min(-1_000_000).max(1_000_000).nullable(), unavailable: z.boolean() }),
  plan_switch_failed: ev({ code }),
  plan_switch_kept_current: ev({}),
  cancel_flow_opened: ev({ trial: z.boolean(), interval: z.enum(["month", "year"]).nullable(), offers: z.enum(CANCEL_OFFER_SETS) }),
  cancel_offer_taken: ev({ offer: z.enum(["pause", "yearly"]) }),
  cancel_continue_clicked: ev({}),
  cancel_reason_selected: ev({ reason: z.enum(CANCEL_REASONS) }),
  cancel_failed: ev({ step: z.enum(CANCEL_STEPS) }),
  cancel_abandoned: ev({ step: z.enum(CANCEL_STEPS) }),
} as const;

export const accountServerEvents = {
  milestone_awarded: ev({ kind: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/) }),
  push_subscribed: ev({ platform: z.enum(["web", "ios_pwa", "android", "desktop", "ios_app", "android_app"]) }),
  notification_sent: ev({ kind, channel: z.enum(["push", "email"]), lagSec: count(7 * 86_400) }),
  notification_failed: ev({ kind, channel: z.enum(["push", "email"]), code }),
  notification_clicked: ev({ kind }),
  email_unsubscribed: ev({ kind: z.enum([...NOTIFY_CHANNEL_KEYS, "all"]) }),
  data_export_requested: ev({}),
  data_export_ready: ev({ games: count(1_000_000), bytes: count(2_000_000_000) }),
  data_export_downloaded: ev({}),
  /** Exactly once per deletion (distinct_id = the deleted user's old ref). */
  account_delete_completed: ev({ source: z.enum(DELETE_SOURCES), hadSubscription: z.boolean(), inTrial: z.boolean(), games: count(1_000_000) }),
  account_delete_failed: ev({ code }),
  membership_resumed: ev({ from: z.enum(["cancelling", "trial_cancelled", "pause"]) }),
  scheduled_change_cancelled: ev({}),
  /** On the next successful payment after `payment_update_clicked`. */
  payment_updated: ev({}),
  billing_degraded: ev({ ms: count(60_000) }),
  plan_switch_confirmed: ev({
    from: z.enum(SWITCH_FROM_PLANS),
    to: plan,
    kind: z.enum(["upgrade", "downgrade"]),
    trial: z.boolean(),
    amountCents: z.number().int().min(-1_000_000).max(1_000_000).nullable(),
  }),
  cancel_confirmed: ev({ reason: z.enum(CANCEL_REASONS), hasComment: z.boolean(), trial: z.boolean(), offerShown: z.enum(CANCEL_OFFER_SETS) }),
  membership_paused: ev({ months: count(12) }),
  membership_pause_cancelled: ev({ months: count(12) }),
  membership_resumed_now: ev({ months: count(12) }),
} as const;

export const accountEvents = { ...accountClientEvents, ...accountServerEvents } as const;
