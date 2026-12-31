// lib/auth/member-access.ts (fix-r23 A): one member rule for the route and the public entry CTAs. The case that broke
// in production: BILLING_PAYWALL=off and a signed-in user without a plan (`/api/me` state "none", member true,
// entitled false). The route opened /play/legend/opera-game for them, while the legend page's "Positions to play"
// button read the claim's `entitled` and offered "Start 7-day Free Trial" → /pricing?reason=required.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { summarizeEntitlement } from "../billing/entitlement-rules";
import { ctaTarget, TRIAL_CTA_LABEL } from "../../components/learn/MemberCta";
import { signedInHome } from "./access-rules";
import { kindOf, readClientHint } from "./client-hint";
import { entitlementOf } from "./membership";
import { BUILD_PAYWALL_ON, hasMemberAccess, paywallOnFrom } from "./member-access";

const NOW = new Date("2026-12-25T12:00:00.000Z");
const catalog = { monthly: "pdt_m", yearly: "pdt_y", lifetime: "pdt_life" };
const md = (over: object = {}) => ({ v: 1 as const, onboarded: true, entitled: false, lapsed: false, trialUsed: false, role: "USER" as const, ...over });
const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const jwt = (payload: object) => `${b64url('{"alg":"RS256","typ":"JWT"}')}.${b64url(JSON.stringify(payload))}.c2ln`;
const SPEC = { memberHref: "/play/legend/opera-game?entry=legend", memberLabel: "Play This Position" };

/** The server's `entitlement.member` for a user row with no plan, as GET /api/me computes it. */
function serverMember(role: "USER" | "ADMIN", paywallEnabled: boolean, trialUsed = false): boolean {
  const record = {
    plan: null,
    planInterval: null,
    subscriptionId: trialUsed ? "sub_old" : null,
    subscriptionStatus: trialUsed ? "cancelled" : null,
    subscriptionProductId: trialUsed ? "pdt_m" : null,
    currentPeriodEnd: trialUsed ? new Date(NOW.getTime() - 86_400_000) : null,
    cancelAtPeriodEnd: false,
    subscriptionUpdatedAt: null,
    trialStartedAt: trialUsed ? new Date(NOW.getTime() - 30 * 86_400_000) : null,
    trialEndsAt: trialUsed ? new Date(NOW.getTime() - 23 * 86_400_000) : null,
  };
  const e = entitlementOf(summarizeEntitlement(record, catalog, NOW), { role, billingCustomerId: null, now: NOW, paywallEnabled });
  return e.member;
}

describe("hasMemberAccess", () => {
  it("opens member routes for the entitled, admins, and everyone signed in while the paywall is off", () => {
    assert.equal(hasMemberAccess({ entitled: true, admin: false, paywall: true }), true);
    assert.equal(hasMemberAccess({ entitled: false, admin: true, paywall: true }), true);
    assert.equal(hasMemberAccess({ entitled: false, admin: false, paywall: false }), true, "paywall off, no plan");
    assert.equal(hasMemberAccess({ entitled: false, admin: false, paywall: true }), false);
  });
});

describe("paywallOnFrom", () => {
  it("is off only for 'off' (any case, spaces ignored); unset and anything else keep the paywall on", () => {
    for (const raw of ["off", "OFF", " off ", "Off"]) assert.equal(paywallOnFrom(raw), false, raw);
    for (const raw of [undefined, null, "", "on", "false", "0", "of"]) assert.equal(paywallOnFrom(raw), true, String(raw));
  });
  it("a build without BILLING_PAYWALL=off keeps the client paywall on (the unit run inlines nothing)", () => {
    // eslint-disable-next-line turbo/no-undeclared-env-vars
    assert.equal(BUILD_PAYWALL_ON, paywallOnFrom(process.env.RC_BUILD_BILLING_PAYWALL));
  });
});

describe("the paywall-off member without a plan (state none, member true, entitled false)", () => {
  it("the server calls them a member", () => {
    assert.equal(serverMember("USER", false), true);
  });
  it("the public CTA's visitor kind is member, so the legend row's button is Play and leads to the game", () => {
    const kind = kindOf(true, md(), false);
    assert.equal(kind, "member");
    const t = ctaTarget(kind, SPEC);
    assert.equal(t.href, SPEC.memberHref);
    assert.equal(t.label, SPEC.memberLabel);
    assert.notEqual(t.label, TRIAL_CTA_LABEL);
    assert.ok(!t.href.startsWith("/pricing"), t.href);
  });
  it("the same from the session cookie (no request): __client_uat + the md claim", () => {
    const cookie = `__client_uat=1700000000; __session=${jwt({ md: md(), iat: 1, exp: 4_000_000_000 })}`;
    assert.equal(readClientHint(cookie, 1_800_000_000, false).kind, "member");
    assert.equal(readClientHint(cookie, 1_800_000_000, true).kind, "none", "paywall on: still the trial CTA");
  });
  it("a lapsed user (trial used) is a member too while the paywall is off, as the route says", () => {
    assert.equal(serverMember("USER", false, true), true);
    assert.equal(kindOf(true, md({ lapsed: true, trialUsed: true }), false), "member");
  });
  it("after onboarding the auth pages send them home, not to /pricing", () => {
    assert.equal(signedInHome(md(), { BILLING_PAYWALL: "off" }), "/home");
    assert.equal(signedInHome(md(), { BILLING_PAYWALL: "on" }), "/pricing");
  });
});

describe("the CTA and the route agree for every viewer", () => {
  it("kindOf(...) === 'member' exactly when entitlementOf(...).member", () => {
    for (const paywall of [true, false]) {
      for (const role of ["USER", "ADMIN"] as const) {
        for (const trialUsed of [false, true]) {
          const claim = md({ role, lapsed: trialUsed, trialUsed });
          assert.equal(kindOf(true, claim, paywall) === "member", serverMember(role, paywall, trialUsed), JSON.stringify({ paywall, role, trialUsed }));
        }
      }
    }
    // Entitled: a member whatever the switch says.
    for (const paywall of [true, false]) assert.equal(kindOf(true, md({ entitled: true }), paywall), "member");
    // Signed out stays out: the CTA is the sign-up one (the route would ask them to sign in).
    assert.equal(kindOf(false, null, false), "out");
  });
});
