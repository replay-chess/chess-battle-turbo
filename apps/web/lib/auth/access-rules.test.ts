// Plan §12.1 lib/auth/access-rules.test.ts: signed out passes; signed in on /sign-in → redirect_url when safe, else
// /home, /pricing or /onboarding by claims; /sign-up/verify and /sign-in/factor-two are never redirected.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AUTH_PAGE_PATHS, authPageTarget, isAuthPagePath, signedInHome } from "./access-rules";

const MEMBER = { v: 1, onboarded: true, entitled: true, lapsed: false, trialUsed: true, role: "USER" };
const NON_MEMBER = { ...MEMBER, entitled: false };
const NEW_USER = { ...MEMBER, onboarded: false, entitled: false };

const run = (pathname: string, search: string, md: unknown, signedIn = true, env = {}) =>
  authPageTarget({ pathname, search, signedIn, md, env });

describe("authPageRule (plan §7.4 step 5)", () => {
  it("only /sign-in and /sign-up, exactly", () => {
    assert.deepEqual(AUTH_PAGE_PATHS, ["/sign-in", "/sign-up"]);
    assert.equal(isAuthPagePath("/sign-in"), true);
    assert.equal(isAuthPagePath("/sign-up/"), true);
    for (const p of ["/sign-up/verify", "/sign-in/factor-two", "/sign-in/factor-one", "/sign-in/sso-callback", "/reset-password", "/sso-callback", "/sign-inx", "/"]) {
      assert.equal(isAuthPagePath(p), false, p);
      assert.equal(run(p, "", MEMBER), null, p);
    }
  });

  it("signed out always passes", () => {
    assert.equal(run("/sign-in", "?redirect_url=%2Ftrain", MEMBER, false), null);
    assert.equal(run("/sign-up", "", null, false), null);
  });

  it("signed in: a safe redirect_url wins", () => {
    assert.equal(run("/sign-in", "?redirect_url=%2Ftrain", MEMBER), "/train");
    assert.equal(run("/sign-up", "?redirect_url=/play/legend/kasparov-topalov-1999&plan=yearly", NON_MEMBER), "/play/legend/kasparov-topalov-1999");
  });

  it("signed in: an unsafe redirect_url is ignored", () => {
    for (const r of ["//evil.com", "https://evil.com", "/sign-in", "/admin", "javascript:alert(1)"]) {
      assert.equal(run("/sign-in", `?redirect_url=${encodeURIComponent(r)}`, MEMBER), "/home", r);
    }
  });

  it("signed in: Clerk's absolute redirect_url counts on this host only", () => {
    const at = (r: string, host?: string) => authPageTarget({ pathname: "/sign-in", search: `?redirect_url=${encodeURIComponent(r)}`, signedIn: true, md: MEMBER, env: {}, host });
    assert.equal(at("http://localhost:4100/play/legend/kasparov-topalov-1999", "localhost:4100"), "/play/legend/kasparov-topalov-1999");
    assert.equal(at("https://replaychess.example/train?tab=bank", "replaychess.example"), "/train?tab=bank");
    assert.equal(at("https://evil.example/train", "replaychess.example"), "/home");
    assert.equal(at("http://localhost:4100/train"), "/home");
    assert.equal(at("http://localhost:4100/admin", "localhost:4100"), "/home");
  });

  it("signed in without a target: by claims", () => {
    assert.equal(run("/sign-in", "", MEMBER), "/home");
    assert.equal(run("/sign-in", "", NON_MEMBER), "/pricing");
    assert.equal(run("/sign-in", "", NEW_USER), "/onboarding");
    assert.equal(run("/sign-in", "", undefined), "/onboarding");
    assert.equal(run("/sign-in", "", { ...NON_MEMBER, role: "ADMIN" }), "/home");
    assert.equal(run("/sign-in", "", NON_MEMBER, true, { BILLING_PAYWALL: "off" }), "/home");
  });

  it("signedInHome tolerates junk claims", () => {
    assert.equal(signedInHome("x"), "/onboarding");
    assert.equal(signedInHome([1]), "/onboarding");
  });
});
