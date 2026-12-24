// Sign-up attribution (plan S12): allowlisted sources, kinds, plan intent, metadata; the kinds stay equal to the
// @repo/analytics enum.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SIGNUP_PLANS, SIGNUP_SOURCE_KINDS } from "@repo/analytics/events/auth";
import {
  SIGNUP_SOURCE_KIND_VALUES,
  normalisePlanIntent,
  normaliseSignupSource,
  signupMetadata,
  signupSourceFromMetadata,
  signupSourceKind,
} from "./signup-source";

describe("signup source (plan S12)", () => {
  it("keeps the allowlisted values", () => {
    for (const v of ["nav", "landing_hero", "landing_price_monthly", "landing_price_yearly", "pricing", "challenge", "other", "ios", "android", "position:kasparov-topalov-1999", "blog:how-we-grade"]) {
      assert.equal(normaliseSignupSource(v), v);
    }
    assert.equal(normaliseSignupSource(" Pricing "), "pricing");
  });

  it("drops everything else", () => {
    for (const v of ["", "evil", "position:", "position:../x", "blog:a b", "javascript:alert(1)", `blog:${"a".repeat(200)}`, 42, null, undefined]) {
      assert.equal(normaliseSignupSource(v), null, String(v));
    }
  });

  it("kinds", () => {
    assert.equal(signupSourceKind("position:kasparov-topalov-1999"), "position");
    assert.equal(signupSourceKind("blog:x"), "blog");
    assert.equal(signupSourceKind("landing_hero"), "landing_hero");
    assert.equal(signupSourceKind("ios"), "ios");
    assert.equal(signupSourceKind("android"), "android");
    assert.equal(signupSourceKind("evil"), "none");
    assert.equal(signupSourceKind(null), "none");
    for (const k of SIGNUP_SOURCE_KIND_VALUES) assert.ok((SIGNUP_SOURCE_KINDS as readonly string[]).includes(k));
    assert.deepEqual([...SIGNUP_SOURCE_KIND_VALUES].sort(), [...SIGNUP_SOURCE_KINDS].sort());
  });

  it("plan intent and metadata", () => {
    assert.equal(normalisePlanIntent("yearly"), "yearly");
    assert.equal(normalisePlanIntent("lifetime"), null);
    assert.ok((SIGNUP_PLANS as readonly string[]).includes("monthly"));
    assert.deepEqual(signupMetadata("pricing", "monthly"), { signupSource: "pricing", planIntent: "monthly", v: 1 });
    assert.deepEqual(signupMetadata("evil", "x"), { signupSource: null, planIntent: null, v: 1 });
    for (const native of ["ios", "android"]) assert.equal(signupMetadata(native, null).signupSource, null, "a web page cannot claim an app sign-up");
  });

  it("reads Clerk unsafeMetadata", () => {
    assert.equal(signupSourceFromMetadata({ signupSource: "nav", v: 1 }), "nav");
    assert.equal(signupSourceFromMetadata({ signupSource: "android", v: 1 }), "android");
    assert.equal(signupSourceFromMetadata({ signupSource: "<script>" }), null);
    assert.equal(signupSourceFromMetadata(null), null);
    assert.equal(signupSourceFromMetadata(["nav"]), null);
  });
});
