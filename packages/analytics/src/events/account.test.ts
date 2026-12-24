// Profile, settings, notifications, account and membership events (phase-10 plan §10.1): every event registered once
// with a closed property set (extra keys refused), the "S" events classified as server events, no free-text or
// personal property anywhere (PII walk over realistic payloads), and the enums it repeats equal the wire contracts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CANCEL_FEEDBACK_VALUES, MEMBERSHIP_VIEW_STATES } from "../../../contracts/src/http/billing.plain";
import { CHANNEL_KEYS, NOTIFICATION_KINDS, NOTIF_PROMPT_ENTRIES, REMINDER_TIMES } from "../../../contracts/src/http/notifications.plain";
import { TIME_CLASS_SLUGS } from "../../../contracts/src/http/p04-plain";
import { PROFILE_FIELDS } from "../../../contracts/src/socket/user";
import { CONSENT_EXEMPT, EVENTS, SERVER_EVENTS, parseEvent } from "../index";
import { FORBIDDEN_PROPERTY_NAMES, findPii } from "../pii";
import {
  ACCOUNT_MEMBER_STATES,
  CANCEL_REASONS,
  NOTIFY_CHANNEL_KEYS,
  NOTIFY_KINDS,
  NOTIF_ENTRIES,
  PROFILE_EDIT_FIELDS,
  PROFILE_POOLS,
  REMINDER_TIME_OPTIONS,
  accountClientEvents,
  accountEvents,
  accountServerEvents,
} from "./account";

const SERVER = [
  "milestone_awarded", "push_subscribed", "notification_sent", "notification_failed", "notification_clicked",
  "email_unsubscribed", "data_export_requested", "data_export_ready", "data_export_downloaded",
  "account_delete_completed", "account_delete_failed", "membership_resumed", "scheduled_change_cancelled",
  "payment_updated", "billing_degraded", "plan_switch_confirmed", "cancel_confirmed", "membership_paused",
  "membership_pause_cancelled", "membership_resumed_now",
];
const CLIENT = [
  "profile_viewed", "profile_tab_changed", "profile_rating_pool_changed", "profile_link_copied", "profile_view_as_public_clicked",
  "profile_games_searched", "profile_games_filtered", "profile_games_bulk_mode_toggled", "games_bulk_review_requested",
  "games_exported", "profile_game_opened", "profile_stats_viewed", "profile_milestones_viewed", "profile_challenge_clicked",
  "profile_watch_live_clicked", "h2h_review_clicked", "player_blocked", "player_unblocked", "player_reported",
  "guest_profile_cta_clicked", "player_search_used", "profile_edit_opened", "profile_edit_saved", "profile_edit_failed",
  "avatar_upload_started", "avatar_upload_failed", "profile_visibility_changed", "settings_viewed", "settings_section_opened",
  "settings_changed", "settings_sync_failed", "prefs_synced_remote", "appearance_theme_changed", "sound_test_played",
  "sound_unblocked", "notif_prompt_shown", "push_enable_clicked", "push_permission_result", "push_test_sent",
  "notification_channel_changed", "reminder_time_changed", "quiet_hours_toggled", "account_email_change_started",
  "account_email_changed", "account_email_code_failed", "account_password_changed", "username_change_started",
  "username_changed", "username_change_failed", "account_delete_opened", "account_delete_confirm_matched",
  "account_delete_kept", "membership_viewed", "membership_action_clicked", "payment_update_clicked", "billing_portal_opened",
  "invoice_downloaded", "plan_switch_opened", "plan_switch_previewed", "plan_switch_failed", "plan_switch_kept_current",
  "cancel_flow_opened", "cancel_offer_taken", "cancel_continue_clicked", "cancel_reason_selected", "cancel_failed",
  "cancel_abandoned",
];

/** One realistic payload per event (the board's member: Blitz 1184, 412 games, monthly Coaching). */
const SAMPLES: Record<string, Record<string, unknown>> = {
  profile_viewed: { mode: "other", tab: "overview", online: true, device: "desktop", member_state: "active" },
  profile_tab_changed: { tab: "stats", mode: "own" },
  profile_rating_pool_changed: { pool: "rapid" },
  profile_link_copied: {},
  profile_view_as_public_clicked: {},
  profile_games_searched: { len: 6 },
  profile_games_filtered: { result: "win", sources: ["replay", "chesscom"], legendOnly: false },
  profile_games_bulk_mode_toggled: { on: true },
  games_bulk_review_requested: { n: 12, queued: 9, alreadyDone: 3, from: "profile" },
  games_exported: { n: 412, all: true, from: "archive" },
  profile_game_opened: { source: "replay", reviewStatus: "done", target: "review" },
  profile_stats_viewed: { pool: "blitz", own: false, enough: true },
  profile_milestones_viewed: { achieved: 7, next: 3 },
  profile_challenge_clicked: {},
  profile_watch_live_clicked: {},
  h2h_review_clicked: {},
  player_blocked: {},
  player_unblocked: {},
  player_reported: { reason: "inappropriate_name", hasNote: true, hasGame: false },
  guest_profile_cta_clicked: { cta: "trial" },
  player_search_used: { results: 3 },
  profile_edit_opened: { fields: [] },
  profile_edit_saved: { fields: ["displayName", "bio"] },
  profile_edit_failed: { code: "validation_failed" },
  avatar_upload_started: {},
  avatar_upload_failed: { reason: "too_large" },
  profile_visibility_changed: { to: "private", from: "account" },
  settings_viewed: { section: "board" },
  settings_section_opened: { section: "notifications", from: "list" },
  settings_changed: { section: "board", keys: ["theme", "coords"] },
  settings_sync_failed: { attempts: 3 },
  prefs_synced_remote: { lagMs: 840 },
  appearance_theme_changed: { to: "dark" },
  sound_test_played: { sound: "capture" },
  sound_unblocked: {},
  notif_prompt_shown: { entry: "review_complete" },
  push_enable_clicked: { entry: "settings" },
  push_permission_result: { result: "granted" },
  push_test_sent: {},
  notification_channel_changed: { kind: "mistakes_due", channel: "email", on: true },
  reminder_time_changed: { time: "21:30" },
  quiet_hours_toggled: { on: false },
  account_email_change_started: {},
  account_email_changed: {},
  account_email_code_failed: {},
  account_password_changed: { wasSet: true },
  username_change_started: {},
  username_changed: {},
  username_change_failed: { reason: "cooldown" },
  account_delete_opened: { blockers: [] },
  account_delete_confirm_matched: { blockers: [] },
  account_delete_kept: { blockers: ["in_game"] },
  membership_viewed: { state: "past_due" },
  membership_action_clicked: { action: "update_payment", state: "past_due" },
  payment_update_clicked: {},
  billing_portal_opened: {},
  invoice_downloaded: {},
  plan_switch_opened: { from: "monthly", to: "yearly", trial: false },
  plan_switch_previewed: { to: "yearly", amountCents: 4_784, unavailable: false },
  plan_switch_failed: { code: "payment_declined" },
  plan_switch_kept_current: {},
  cancel_flow_opened: { trial: false, interval: "month", offers: "both" },
  cancel_offer_taken: { offer: "pause" },
  cancel_continue_clicked: {},
  cancel_reason_selected: { reason: "unused" },
  cancel_failed: { step: "submitting" },
  cancel_abandoned: { step: "reason" },
  milestone_awarded: { kind: "GAMES_PLAYED" },
  push_subscribed: { platform: "ios_pwa" },
  notification_sent: { kind: "MISTAKES_DUE", channel: "push", lagSec: 4 },
  notification_failed: { kind: "WEEKLY_PROGRESS", channel: "email", code: "budget_deferred" },
  notification_clicked: { kind: "MISTAKES_DUE" },
  email_unsubscribed: { kind: "weekly_progress" },
  data_export_requested: {},
  data_export_ready: { games: 412, bytes: 1_530_000 },
  data_export_downloaded: {},
  account_delete_completed: { source: "user", hadSubscription: true, inTrial: false, games: 412 },
  account_delete_failed: { code: "internal" },
  membership_resumed: { from: "cancelling" },
  scheduled_change_cancelled: {},
  payment_updated: {},
  billing_degraded: { ms: 4_000 },
  plan_switch_confirmed: { from: "monthly", to: "yearly", kind: "upgrade", trial: false, amountCents: 4_784 },
  cancel_confirmed: { reason: "too_expensive", hasComment: true, trial: false, offerShown: "both" },
  membership_paused: { months: 1 },
  membership_pause_cancelled: { months: 1 },
  membership_resumed_now: { months: 1 },
};

describe("account events (phase-10 §10.1)", () => {
  it("registers every §10.1 event exactly once, split into client and server (S) registries", () => {
    assert.deepEqual(Object.keys(accountClientEvents).sort(), [...CLIENT].sort());
    assert.deepEqual(Object.keys(accountServerEvents).sort(), [...SERVER].sort());
    assert.equal(Object.keys(accountEvents).length, CLIENT.length + SERVER.length, "no name in both registries");
    for (const name of [...CLIENT, ...SERVER]) assert.ok(name in EVENTS, name);
  });

  it("server events are classified as such; only delivery, billing health and deletion go out without consent", () => {
    for (const name of SERVER) assert.equal(SERVER_EVENTS.has(name), true, name);
    for (const name of CLIENT) assert.equal(SERVER_EVENTS.has(name), false, name);
    const exempt = [...SERVER, ...CLIENT].filter((name) => CONSENT_EXEMPT.has(name)).sort();
    assert.deepEqual(exempt, ["account_delete_completed", "account_delete_failed", "billing_degraded", "notification_failed", "notification_sent"]);
  });

  it("every sample parses through the registry; an extra key is refused", () => {
    assert.deepEqual(Object.keys(SAMPLES).sort(), [...CLIENT, ...SERVER].sort(), "one sample per event");
    for (const [name, props] of Object.entries(SAMPLES)) {
      assert.deepEqual(parseEvent(name, { ...props, app_env: "dev", $lib: "web" }), { ok: true }, name);
      assert.equal(parseEvent(name, { ...props, sneaky: 1 }).ok, false, `${name} is closed`);
    }
  });

  it("no forbidden property names, and no PII in any sample (the e2e guard's walk)", () => {
    for (const [name, schema] of Object.entries(accountEvents)) {
      for (const key of Object.keys(schema.shape)) {
        assert.equal((FORBIDDEN_PROPERTY_NAMES as readonly string[]).includes(key), false, `${name}.${key}`);
        // `hasNote` / `hasComment` are booleans (whether one was given), never the text.
        if (!/^has[A-Z]/.test(key)) assert.doesNotMatch(key, /email|username|display|bio|note|comment|text|url|ref$/i, `${name}.${key}`);
      }
    }
    const forbidden = ["knightowl_88", "Priya Raman", "priya@example.com", "Najdorf fan"];
    for (const [name, props] of Object.entries(SAMPLES)) assert.deepEqual(findPii(props, forbidden), [], name);
  });

  it("refuses free text where a closed value is expected", () => {
    assert.equal(parseEvent("settings_changed", { section: "board", keys: ["theme=walnut"] }).ok, false, "keys only, no values");
    assert.equal(parseEvent("profile_edit_saved", { fields: ["Priya Raman"] }).ok, false);
    assert.equal(parseEvent("profile_edit_failed", { code: "Couldn't save your changes." }).ok, false);
    assert.equal(parseEvent("milestone_awarded", { kind: "10 games played" }).ok, false);
    assert.equal(parseEvent("profile_games_searched", { len: 41 }).ok, false);
  });

  it("the enums it repeats equal the wire contracts (no drift)", () => {
    assert.deepEqual([...ACCOUNT_MEMBER_STATES], [...MEMBERSHIP_VIEW_STATES]);
    assert.deepEqual([...CANCEL_REASONS], [...CANCEL_FEEDBACK_VALUES]);
    assert.deepEqual([...NOTIFY_CHANNEL_KEYS], [...CHANNEL_KEYS]);
    assert.deepEqual([...NOTIFY_KINDS], [...NOTIFICATION_KINDS]);
    assert.deepEqual([...NOTIF_ENTRIES], [...NOTIF_PROMPT_ENTRIES]);
    assert.deepEqual([...REMINDER_TIME_OPTIONS], [...REMINDER_TIMES]);
    assert.deepEqual([...PROFILE_POOLS], [...TIME_CLASS_SLUGS]);
    assert.deepEqual([...PROFILE_EDIT_FIELDS], PROFILE_FIELDS.filter((f) => f !== "timeZone"));
  });
});
