// Every Phase 11 event is asserted through a sink by at least one spec (phase-11 plan §15 "Telemetry": "every event in
// §10.1 registered with a zod schema, asserted through the sink in at least one spec"; testing X6). Reads the P11 area
// registries of @repo/analytics and the e2e sources: an event counts when a spec asserts it by name
// (`telemetry.expect("<name>"`, `sent("<name>")`, `e.event === "<name>"`). The few events no spec of this base can
// reach are listed in NOT_REACHABLE_HERE with the reason and the owner; an entry that a spec starts asserting must be
// removed (the test fails on a stale entry), so the list only shrinks.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { authEvents } from "../../../../packages/analytics/src/events/auth";
import { consentEvents } from "../../../../packages/analytics/src/events/consent";
import { errorsEvents } from "../../../../packages/analytics/src/events/errors";
import { landingEvents } from "../../../../packages/analytics/src/events/landing";
import { maintenanceEvents } from "../../../../packages/analytics/src/events/maintenance";
import { marketingEvents } from "../../../../packages/analytics/src/events/marketing";
import { offlineEvents } from "../../../../packages/analytics/src/events/offline";
import { pricingEvents } from "../../../../packages/analytics/src/events/pricing";
import { pwaEvents } from "../../../../packages/analytics/src/events/pwa";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const E2E = path.join(WEB, "e2e");

/** Registered P11 events that no spec of this base can carry, with the reason and who lights them up. */
const NOT_REACHABLE_HERE: Record<string, string> = {
  renew_sheet_opened:
    "fix-r28 wired it in RenewSheet (the coach passes from=\"coach\"; unit: components/billing/RenewSheet.test.ts); the sheet shows only on the coach's in-place 402 (D18), which no P11 spec opens: the coach specs assert the coach's own coach_paywall_* events",
  renew_option_clicked: "fix-r28: RenewSheet's primary action for a failed payment (same sheet, same reason)",
  renew_cta_clicked: "fix-r28: RenewSheet's primary action (same sheet, same reason)",
  renew_sheet_dismissed: "fix-r28: RenewSheet's Not now row (same sheet, same reason)",
  account_relinked:
    "fix-r28 server event: a NEW Clerk user whose verified email matches an existing users row (delete and re-create a Clerk user); unit: lib/auth/account-relinked.test.ts",
  auth_session_started:
    "fix-r28 server event: sent from Clerk's `session.created` webhook, which no e2e server receives (Clerk cannot reach it); unit: lib/account/session-started.test.ts",
  maintenance_refused_action:
    "notifyMaintenanceRefusal() is called by Phase 9's queue / challenge and Phase 12's find match on a `maintenance` socket ack (not in this base; the ack itself is proven by maintenance-in-game.spec.ts)",
  maintenance_offline_action:
    "needs a device that saved the member's pages on the same origin before the window started; the e2e maintenance server is in maintenance from boot (its own origin), so it is a stage-B owner-test step (row 6) on the dev site",
};

/**
 * Events whose only assertions sit in stage-B-only tests (they create or change a Clerk user, so they are skipped in
 * stage A by `stageBOnly`): asserted, but reached only on the deployed dev site. Listed apart so a stage-A run never
 * reports them as covered (FIX-1, verify-1 tests m2); the test below checks every assertion of each sits in such a test.
 */
const STAGE_B_ONLY: Record<string, string> = {
  auth_reset_completed: "auth/reset.spec.ts: the reset that changes the password (Clerk user change)",
  auth_verify_completed: "auth/verify.spec.ts: the verify that completes a new sign-up (Clerk user creation)",
  auth_signup_completed: "auth/verify.spec.ts: same test",
  account_created: "auth/sign-up.spec.ts: a new Clerk user",
};

/** The test (`test(` … up to the needle) that holds each occurrence of `needle` in `text`. */
function enclosingTests(text: string, needle: string): string[] {
  const out: string[] = [];
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
    const start = Math.max(text.lastIndexOf("\n  test(", at), text.lastIndexOf("\ntest(", at), text.lastIndexOf("\n    test(", at));
    out.push(text.slice(Math.max(0, start), at));
  }
  return out;
}

function specFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "__screenshots__" && name !== "node_modules") out.push(...specFiles(p));
    } else if (/\.spec\.ts$/.test(name) || p.includes(`${path.sep}_lib${path.sep}`)) out.push(p);
  }
  return out;
}

const P11_EVENTS = Object.keys({
  ...landingEvents,
  ...pricingEvents,
  ...marketingEvents,
  ...authEvents,
  ...errorsEvents,
  ...offlineEvents,
  ...maintenanceEvents,
  ...consentEvents,
  ...pwaEvents,
}).sort();

describe("Phase 11 telemetry coverage", () => {
  const sources = specFiles(E2E).map((f) => ({ file: path.relative(WEB, f), text: readFileSync(f, "utf8") }));
  const assertedIn = (name: string) =>
    sources
      .filter(({ text }) =>
        [`expect("${name}"`, `sent("${name}")`, `e.event === "${name}"`, `.expect(\n      "${name}"`].some((needle) => text.includes(needle)),
      )
      .map((s) => s.file);

  it("knows the P11 registry (§10.1)", () => {
    assert.ok(P11_EVENTS.length >= 70, `only ${P11_EVENTS.length} P11 events found`);
    for (const name of Object.keys(NOT_REACHABLE_HERE)) assert.ok(P11_EVENTS.includes(name), `${name} is not a registered P11 event`);
  });

  it("every P11 event is asserted through a sink by a spec, or listed with its reason", () => {
    const missing = P11_EVENTS.filter((name) => !(name in NOT_REACHABLE_HERE) && assertedIn(name).length === 0);
    assert.deepEqual(missing, [], `P11 events no spec asserts: ${missing.join(", ")}`);
  });

  it("no stale entry: an event a spec now asserts leaves NOT_REACHABLE_HERE", () => {
    const stale = Object.keys(NOT_REACHABLE_HERE).filter((name) => assertedIn(name).length > 0);
    assert.deepEqual(stale, []);
  });

  it("stage-B-only events: every assertion sits in a test that calls stageBOnly (not stage-A coverage)", () => {
    for (const name of Object.keys(STAGE_B_ONLY)) {
      assert.ok(P11_EVENTS.includes(name), `${name} is not a registered P11 event`);
      const blocks = sources.flatMap(({ text }) => enclosingTests(text, `"${name}"`));
      assert.ok(blocks.length > 0, `${name}: asserted nowhere`);
      for (const block of blocks) assert.match(block, /stageBOnly/, `${name}: asserted in a test that runs in stage A; move it out of STAGE_B_ONLY`);
    }
  });

  it("stage A: the events asserted by tests that run here (the count the sign-off reports)", () => {
    const stageA = P11_EVENTS.filter((name) => !(name in NOT_REACHABLE_HERE) && !(name in STAGE_B_ONLY));
    assert.equal(stageA.length + Object.keys(STAGE_B_ONLY).length + Object.keys(NOT_REACHABLE_HERE).length, P11_EVENTS.length);
    for (const name of stageA) assert.ok(assertedIn(name).length > 0, name);
  });
});
