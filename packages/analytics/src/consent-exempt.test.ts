// Server events and consent (phase-11 plan §10.2, §12.0 X6; docs/native/BACKEND-COMPLIANCE.md C1): every event of EVENTS
// is sent by exactly one side, a server event needs the stored consent unless it is a service event with a written
// reason, and no service event can carry a reference to the account in its properties.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONSENT_EXEMPT, EVENTS, SERVER_EVENTS, SERVICE_EVENT_REASONS, declaredProperties, isConsentExempt, isServerEvent, type EventName } from "./index";
import { accountClientEvents } from "./events/account";
import { adminClientEvents } from "./events/admin";
import { accountsClientEvents } from "./events/accounts";
import { authClientEvents } from "./events/auth";
import { billingClientEvents } from "./events/billing";
import { coachClientEvents } from "./events/coach";
import { consentClientEvents } from "./events/consent";
import { errorsClientEvents } from "./events/errors";
import { gameClientEvents } from "./events/game";
import { homeClientEvents } from "./events/home";
import { landingClientEvents } from "./events/landing";
import { learnClientEvents } from "./events/learn";
import { maintenanceClientEvents } from "./events/maintenance";
import { marketingClientEvents } from "./events/marketing";
import { offlineClientEvents } from "./events/offline";
import { onboardingClientEvents } from "./events/onboarding";
import { playClientEvents } from "./events/play";
import { pricingClientEvents } from "./events/pricing";
import { pwaClientEvents } from "./events/pwa";
import { reviewClientEvents } from "./events/review";
import { shellEvents } from "./events/shell";
import { systemClientEvents } from "./events/system";
import { trainClientEvents } from "./events/train";
import { tournamentsClientEvents } from "./events/tournaments";
import { weaknessClientEvents } from "./events/weakness";
import { launchClientEvents } from "./events/launch";

const CLIENT = new Set(
  [
    shellEvents,
    systemClientEvents,
    gameClientEvents,
    reviewClientEvents,
    billingClientEvents,
    onboardingClientEvents,
    accountsClientEvents,
    trainClientEvents,
    homeClientEvents,
    weaknessClientEvents,
    landingClientEvents,
    pricingClientEvents,
    marketingClientEvents,
    authClientEvents,
    errorsClientEvents,
    offlineClientEvents,
    maintenanceClientEvents,
    consentClientEvents,
    pwaClientEvents,
    coachClientEvents,
    learnClientEvents,
    playClientEvents,
    accountClientEvents,
    tournamentsClientEvents,
    adminClientEvents,
    launchClientEvents,
  ].flatMap((r) => Object.keys(r)),
);

describe("consentExempt", () => {
  it("is the short list of service events, each with a reason", () => {
    // A change here is a privacy decision: the event is sent for people who said no (without their reference).
    assert.deepEqual([...CONSENT_EXEMPT].sort(), [
      "account_created",
      "account_delete_completed",
      "account_delete_failed",
      "billing_degraded",
      "billing_refreshed",
      "coach_breaker_tripped",
      "notification_failed",
      "notification_sent",
      "subscription_activated",
      "trial_ledger_hit",
      "trial_started",
      "webhook_processed",
    ]);
    for (const [name, reason] of Object.entries(SERVICE_EVENT_REASONS)) {
      assert.ok(reason.length > 30, name);
      assert.equal(isServerEvent(name), true, name);
    }
  });

  it("holds back what a person does: games, reviews, training, the coach, admin work", () => {
    for (const name of ["game_started", "analysis_ready", "train_attempts_applied", "coach_answer_completed", "admin_action", "notification_clicked", "cancel_confirmed"]) {
      assert.equal(isServerEvent(name), true, name);
      assert.equal(isConsentExempt(name), false, name);
    }
  });

  it("a service event has no property that could name the account", () => {
    for (const name of CONSENT_EXEMPT) {
      for (const key of declaredProperties(name as EventName)) assert.doesNotMatch(key, /(?:^|_)(?:ref|id|user|account|email|name|code_hash|slug)$|Ref$|Id$/, `${name}.${key}`);
    }
  });

  it("never marks a client event exempt (they wait for analytics consent)", () => {
    for (const name of CLIENT) assert.equal(isConsentExempt(name), false, name);
    for (const name of ["consent_choice", "landing_viewed", "shell_nav_click", "train_session_started"]) {
      assert.equal(isConsentExempt(name), false, name);
    }
  });

  it("every registered event is sent by exactly one side (a new registry must be classified)", () => {
    for (const name of Object.keys(EVENTS)) {
      const client = CLIENT.has(name);
      const server = SERVER_EVENTS.has(name);
      assert.ok(client !== server, `${name}: client=${client} server=${server}`);
    }
    for (const name of SERVER_EVENTS) assert.ok(Object.hasOwn(EVENTS, name), `${name} is not in EVENTS`);
  });

  it("unknown names are not exempt", () => {
    assert.equal(isConsentExempt("not_an_event"), false);
    assert.equal(isConsentExempt("toString"), false);
    assert.equal(isServerEvent("not_an_event"), false);
    assert.equal(isConsentExempt(""), false);
  });
});
