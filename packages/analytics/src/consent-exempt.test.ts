// The registry's consentExempt field (phase-11 plan §10.2, §12.0 X6): every server-side event is exempt, no client
// event is, the plan's named server truths are in the set, and every event of EVENTS belongs to exactly one side.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CONSENT_EXEMPT, EVENTS, isConsentExempt } from "./index";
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
  it("marks the plan's server truths exempt (account_created, trial_started, subscription_activated)", () => {
    for (const name of ["account_created", "trial_started", "subscription_activated"]) {
      assert.equal(isConsentExempt(name), true, name);
    }
  });

  it("never marks a client event exempt (they wait for analytics consent)", () => {
    for (const name of CLIENT) assert.equal(isConsentExempt(name), false, name);
    for (const name of ["consent_choice", "landing_viewed", "shell_nav_click", "train_session_started"]) {
      assert.equal(isConsentExempt(name), false, name);
    }
  });

  it("every registered event is exactly one of client or exempt (a new registry must be classified)", () => {
    for (const name of Object.keys(EVENTS)) {
      const client = CLIENT.has(name);
      const exempt = CONSENT_EXEMPT.has(name);
      assert.ok(client !== exempt, `${name}: client=${client} exempt=${exempt}`);
    }
    for (const name of CONSENT_EXEMPT) assert.ok(Object.hasOwn(EVENTS, name), `${name} is not in EVENTS`);
  });

  it("unknown names are not exempt", () => {
    assert.equal(isConsentExempt("not_an_event"), false);
    assert.equal(isConsentExempt(""), false);
  });
});
