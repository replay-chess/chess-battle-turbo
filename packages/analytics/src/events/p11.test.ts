// Phase 11 events (phase-11 plan §10.1, §10.2; TST X6): every §10.1 event is registered once with a closed property
// set, a realistic sample of each parses (and shows no PII), an extra key is refused, the enums that repeat wire
// contracts equal them (drift guard; the package has no runtime dependency on contracts), the reused P2/P4 events
// are not declared again, and the one P11 server event is account_created.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONTACT_TOPICS } from "../../../contracts/src/http/contact";
import { ConsentMethod, ConsentSource } from "../../../contracts/src/http/consent";
import { ReturnTargetKind } from "../../../contracts/src/http/return-target";
import { SEARCH_TYPES } from "../../../contracts/src/http/search";
import { NOTICE_AREAS, NoticeMode } from "../../../contracts/src/http/system";
import { EVENTS, parseEvent } from "../index";
import { findPii } from "../pii";
import { authClientEvents, authServerEvents, AUTH_TARGET_KINDS } from "./auth";
import { billingEvents } from "./billing";
import { consentClientEvents, CONSENT_METHODS, CONSENT_SOURCES } from "./consent";
import { errorsClientEvents, ERROR_SEARCH_TYPES } from "./errors";
import { gameEvents } from "./game";
import { landingClientEvents } from "./landing";
import { maintenanceClientEvents, MAINTENANCE_AREAS, MAINTENANCE_MODES } from "./maintenance";
import { CONTACT_EVENT_TOPICS, CONTACT_TOPIC_PARAMS, marketingClientEvents } from "./marketing";
import { offlineClientEvents, offlineMsBucket } from "./offline";
import { DESTINATION_KINDS, pricingClientEvents } from "./pricing";
import { pwaClientEvents } from "./pwa";

const P11_CLIENT = {
  ...landingClientEvents,
  ...pricingClientEvents,
  ...marketingClientEvents,
  ...authClientEvents,
  ...errorsClientEvents,
  ...offlineClientEvents,
  ...maintenanceClientEvents,
  ...consentClientEvents,
  ...pwaClientEvents,
};

const SAMPLES: Record<keyof typeof P11_CLIENT | keyof typeof authServerEvents, Record<string, unknown>> = {
  landing_viewed: { signed_in: false },
  landing_cta_clicked: { cta: "hero_trial", signed_in: false },
  landing_section_viewed: { section: "coach" },
  pricing_viewed: { state: "trial_used", banner: "required", plan_default: "monthly", has_redirect: true },
  pricing_plan_toggled: { plan: "yearly" },
  pricing_cta_clicked: { state: "logged_in", plan: "monthly" },
  pricing_faq_opened: { question_id: "cancel-any-time" },
  paywall_shown: { reason: "required", destination_kind: "legend_position" },
  renew_sheet_opened: { from: "api_402", payment_first: false },
  renew_cta_clicked: { plan: "yearly" },
  renew_option_clicked: { option: "past_reviews" },
  renew_sheet_dismissed: { method: "not_now" },
  about_viewed: {},
  about_cta_clicked: { cta: "start_trial" },
  blog_index_viewed: { category: "all" },
  blog_category_clicked: { category: "openings" },
  blog_post_card_clicked: { slug: "why-you-blunder-in-time-trouble", position: 3 },
  blog_post_viewed: { slug: "why-you-blunder-in-time-trouble", category: "training" },
  blog_read_depth: { slug: "why-you-blunder-in-time-trouble", pct: 75 },
  blog_toc_clicked: { slug: "why-you-blunder-in-time-trouble", heading_id: "the-clock-trap" },
  blog_rail_cta_clicked: { slug: "why-you-blunder-in-time-trouble", signed_in: false, target: "trial" },
  blog_related_clicked: { from: "why-you-blunder-in-time-trouble", to: "the-opera-game" },
  help_viewed: {},
  help_topic_selected: { topic: "billing" },
  help_searched: { q_len: 9, results: 3 },
  help_no_results: { q_len: 14 },
  help_answer_opened: { answer_id: "fair-use" },
  help_contact_clicked: { from: "still_stuck" },
  contact_viewed: { topic_param: "none" },
  contact_submitted: { topic: "billing", signed_in: true },
  contact_failed: { code: "rate_limited" },
  auth_signin_viewed: { has_return_target: true, target_kind: "legend_position" },
  auth_signin_submitted: { method: "password" },
  auth_signin_failed: { code: "form_password_incorrect" },
  auth_signin_completed: { method: "google" },
  auth_reset_clicked: {},
  auth_signup_viewed: { source: "landing_hero", plan: "none" },
  auth_signup_started: { method: "password" },
  auth_signup_failed: { code: "form_identifier_exists" },
  auth_signup_completed: { method: "password", source: "pricing", plan: "monthly" },
  auth_verify_viewed: {},
  auth_verify_failed: { code: "expired" },
  auth_verify_resent: {},
  auth_verify_completed: {},
  auth_reset_started: {},
  auth_reset_code_sent: {},
  auth_reset_failed: { code: "form_code_incorrect" },
  auth_reset_completed: {},
  auth_oauth_returned: { provider: "google", outcome: "cancelled" },
  account_created: { method: "google", signup_source: "position" },
  account_relinked: { method: "google", signup_source: "none" },
  auth_session_started: {},
  error_404_viewed: { path_template: "/game/[gameId]", variant: "missing_game", referrer_host: "www.google.com" },
  error_404_search: { q_len: 8, results: 4 },
  error_404_result_clicked: { type: "legend", rank: 1 },
  error_500_viewed: { boundary: "app", route_template: "/review/[ref]", digest_present: true },
  error_500_retry: { attempt: 2, succeeded: true },
  error_500_report_sent: { has_message: true, via: "api" },
  offline_viewed: { path_template: "/train/bank" },
  offline_item_opened: { kind: "bank" },
  offline_back_online: { offline_ms_bucket: "lt_10m" },
  maintenance_viewed: { mode: "active", affects: ["online", "coach"] },
  maintenance_offline_action: { kind: "bot" },
  maintenance_refused_action: { action: "queue" },
  consent_choice: { analytics: true, replay: false, marketing: false, method: "save", source: "banner" },
  consent_settings_opened: { from: "footer" },
  pwa_prompt_shown: { platform: "ios", trigger: "visit2" },
  pwa_install_result: { outcome: "steps_done" },
  pwa_installed: {},
  pwa_launch: { source: "pwa" },
  pwa_update_shown: { source: "socket", deferred_in_game: true },
  pwa_update_applied: { deferred_in_game: true, waited_ms_bucket: "lt_10m" },
  pwa_update_later: {},
};

/** Every event name of plan §10.1 that P11 declares (the two reused ones excluded) plus §10.2's server event. */
const PLAN_EVENTS = Object.keys(SAMPLES).sort();

describe("P11 events (§10.1)", () => {
  it("registers exactly the plan's events, each once, in the global registry", () => {
    assert.deepEqual(Object.keys({ ...P11_CLIENT, ...authServerEvents }).sort(), PLAN_EVENTS);
    assert.equal(PLAN_EVENTS.length, 73); // 71 of the plan + fix-r28's account_relinked and auth_session_started
    for (const name of PLAN_EVENTS) assert.ok(name in EVENTS, name);
  });

  it("no two area files declare the same name (the EVENTS spread would hide it)", () => {
    // The P11 names are not declared by an earlier phase's area file either.
    for (const n of PLAN_EVENTS) assert.equal(EVENTS[n as keyof typeof EVENTS], { ...P11_CLIENT, ...authServerEvents }[n as keyof typeof SAMPLES], n);
    const names = new Map<string, number>();
    for (const n of Object.keys({ ...P11_CLIENT, ...authServerEvents })) names.set(n, (names.get(n) ?? 0) + 1);
    for (const [n, c] of names) assert.equal(c, 1, n);
  });

  it("reuses P4's checkout_start_failed and P2's server_restart_notice_shown without declaring them again", () => {
    assert.ok("checkout_start_failed" in billingEvents);
    assert.ok("server_restart_notice_shown" in gameEvents);
    assert.equal("checkout_start_failed" in P11_CLIENT, false);
    assert.equal("server_restart_notice_shown" in P11_CLIENT, false);
  });

  for (const [name, sample] of Object.entries(SAMPLES)) {
    it(`${name}: the sample parses, carries no PII, and an extra key is refused`, () => {
      assert.deepEqual(parseEvent(name, { ...sample, app_env: "test", $current_url: "/x" }), { ok: true });
      assert.deepEqual(findPii(sample), [], name);
      assert.equal(parseEvent(name, { ...sample, extra_key: 1 }).ok, false, `${name} accepted an undeclared key`);
    });
  }

  it("refuses free text where the plan wants an id, a length or a template", () => {
    assert.equal(parseEvent("help_searched", { q_len: 9, results: 3, q: "fair use" }).ok, false);
    assert.equal(parseEvent("error_404_viewed", { path_template: "game/abc", variant: "signed_in", referrer_host: "direct" }).ok, false);
    assert.equal(parseEvent("error_404_viewed", { path_template: "/game/[gameId]", variant: "signed_in", referrer_host: "https://x.example/path" }).ok, false);
    assert.equal(parseEvent("auth_signin_failed", { code: "That password isn't right." }).ok, false);
    assert.equal(parseEvent("blog_read_depth", { slug: "a-post", pct: 60 }).ok, false);
    assert.equal(parseEvent("pricing_faq_opened", { question_id: "Can I cancel any time?" }).ok, false);
  });

  it("buckets an offline duration", () => {
    assert.equal(offlineMsBucket(0), "lt_10s");
    assert.equal(offlineMsBucket(59_999), "lt_1m");
    assert.equal(offlineMsBucket(60_000), "lt_10m");
    assert.equal(offlineMsBucket(3_600_000), "gte_1h");
  });
});

describe("P11 enums equal the wire contracts (drift guard)", () => {
  it("search types, return-target kinds, notice modes and areas, contact topics, consent methods and sources", () => {
    assert.deepEqual([...ERROR_SEARCH_TYPES], [...SEARCH_TYPES]);
    assert.deepEqual([...AUTH_TARGET_KINDS], [...ReturnTargetKind.options, "none"]);
    assert.deepEqual([...DESTINATION_KINDS], [...ReturnTargetKind.options, "none"]);
    assert.deepEqual([...MAINTENANCE_MODES], [...NoticeMode.options]);
    assert.deepEqual([...MAINTENANCE_AREAS], [...NOTICE_AREAS]);
    assert.deepEqual([...CONTACT_EVENT_TOPICS], [...CONTACT_TOPICS]);
    assert.deepEqual([...CONTACT_TOPIC_PARAMS], [...CONTACT_TOPICS, "none"]);
    assert.deepEqual([...CONSENT_METHODS], [...ConsentMethod.options]);
    assert.deepEqual([...CONSENT_SOURCES], [...ConsentSource.options]);
  });
});
