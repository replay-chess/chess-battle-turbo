// fix-r28 (product-analytics gaps): every event added or changed there parses its documented shape through the
// registry, refuses an extra key, carries no PII, and is classified (server events are consent-exempt, client ones not).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isConsentExempt } from "../consent-exempt";
import { EVENTS, parseEvent, ratingBand } from "../index";
import { findPii } from "../pii";
import { SIGNUP_SOURCE_KINDS } from "./auth";

const SERVER: Record<string, Record<string, unknown>> = {
  queue_joined_server: { pool: "blitz", tc: "5+3", position_mode: "legend", rating_bucket: 1100, provisional: true },
  queue_left_server: { pool: "blitz", tc: "5+3", outcome: "matched", wait_ms: 4_210, widen_step: 2 },
  auth_session_started: {},
  account_relinked: { method: "google", signup_source: "share" },
  account_created: { method: "password", signup_source: "share", utm_source: "reddit", utm_medium: "social", utm_campaign: "launch-2027", referrer_domain: "old.reddit.com" },
  analysis_batch_queued: { source: "chesscom", count: 42, reason: "import" },
  checkout_started_server: { source: "pricing", plan: "yearly", plan_interval: "year", is_trial: true },
  membership_ended: { plan: "monthly", plan_interval: "month", was_trial: true },
  entitlement_changed: { member_state: "free", plan: "none", plan_interval: "none" },
  home_rendered: {},
  review_rendered: { analysis_state: "done" },
  review_completed_server: {},
  train_session_created: { kind: "bank" },
  train_session_ended: { kind: "bank", solved: 3, total: 4 },
  challenge_created_server: { tc: "5+3", rated: true },
  challenge_link_accepted: { rated: true, start_from: "start", ms_since_created: 61_000 },
  contact_received: { topic: "billing", signed_in: false, delivery: "sent" },
  trial_started: { plan_interval: "month", source: "onboarding", plan: "monthly" },
  subscription_activated: { source: "pricing", plan: "lifetime" },
};

const CLIENT: Record<string, Record<string, unknown>> = {
  auth_signup_viewed: { source: "share", plan: "none", form: "prebuilt" },
  auth_signin_viewed: { has_return_target: false, target_kind: "none", form: "prebuilt" },
  review_complete_viewed: { moments: 3, found: 2 },
};

describe("fix-r28 events", () => {
  for (const [name, sample] of Object.entries({ ...SERVER, ...CLIENT })) {
    it(`${name}: parses with app_env and person properties, refuses an extra key, no PII`, () => {
      assert.ok(name in EVENTS, name);
      // `$set` / `$set_once` are PostHog's own properties: parseEvent drops every `$` key before the strict check.
      assert.deepEqual(parseEvent(name, { ...sample, app_env: "dev", $set: { plan: "monthly" }, $set_once: { signup_method: "google" } }), { ok: true });
      assert.equal(parseEvent(name, { ...sample, extra_key: 1 }).ok, false);
      assert.deepEqual(findPii(sample), []);
    });
  }

  it("server events are consent-exempt, client events are not", () => {
    for (const name of Object.keys(SERVER)) assert.equal(isConsentExempt(name), true, name);
    for (const name of Object.keys(CLIENT)) assert.equal(isConsentExempt(name), false, name);
  });

  it("closed values: no money, no free text, no path in a referrer", () => {
    assert.equal(parseEvent("checkout_started_server", { ...SERVER.checkout_started_server, amount_cents: 500 }).ok, false);
    assert.equal(parseEvent("membership_ended", { ...SERVER.membership_ended, amount: 5 }).ok, false);
    assert.equal(parseEvent("account_created", { method: "google", signup_source: "none", utm_source: "Hello World" }).ok, false);
    assert.equal(parseEvent("account_created", { method: "google", signup_source: "none", referrer_domain: "t.co/abc" }).ok, false);
    assert.equal(parseEvent("queue_left_server", { ...SERVER.queue_left_server, outcome: "moved" }).ok, false);
    assert.equal(parseEvent("queue_joined_server", { ...SERVER.queue_joined_server, rating_bucket: 1184 }).ok, false);
    assert.equal(parseEvent("analysis_batch_queued", { source: "lichess", count: 0, reason: "import" }).ok, false, "an empty batch sends nothing");
    assert.equal(parseEvent("contact_received", { topic: "billing", signed_in: true, delivery: "sent", message: "hi" }).ok, false);
    // fix-r29: the delivery outcome is required and closed.
    assert.equal(parseEvent("contact_received", { topic: "billing", signed_in: true }).ok, false);
    assert.equal(parseEvent("contact_received", { topic: "billing", signed_in: true, delivery: "bounced" }).ok, false);
    assert.ok(parseEvent("contact_received", { topic: "billing", signed_in: true, delivery: "failed" }).ok);
    assert.ok(parseEvent("queue_joined_server", { pool: "rapid", tc: "10+0", rating_bucket: 1500, provisional: false }).ok, "position_mode is optional");
  });

  it("`share` is a sign-up source; rating bands are 200 wide", () => {
    assert.ok((SIGNUP_SOURCE_KINDS as readonly string[]).includes("share"));
    assert.equal(ratingBand(1184), 1000);
    assert.equal(ratingBand(1200), 1200);
    assert.equal(ratingBand(-5), 0);
    assert.equal(ratingBand(9000), 4000);
  });

  it("member_state on the coach cost events is optional and closed", () => {
    assert.equal(EVENTS.coach_answer_completed.shape.member_state.safeParse("trial").success, true);
    assert.equal(EVENTS.coach_answer_completed.shape.member_state.safeParse(undefined).success, true);
    assert.equal(EVENTS.review_text_generated.shape.member_state.safeParse("paid").success, false);
  });
});
