// lib/analytics/super-props.ts (phase-11 plan §10.1 super properties): the layout class matches the shell's breakpoints
// on the phase's device matrix, the buckets are closed sets, and the server fallback carries no browser values.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEVICE_CLASSES,
  MEMBER_STATES,
  VIEWPORT_W_BUCKETS,
  ZOOM_BUCKETS,
  appBuildOf,
  currentSuperProps,
  deviceClassOf,
  initialMemberState,
  noteMemberState,
  notedMemberState,
  viewportWBucketOf,
  zoomBucketOf,
} from "./super-props";

describe("super properties", () => {
  it("device class on the phase's devices", () => {
    assert.equal(deviceClassOf(1440, 900, false), "desktop");
    assert.equal(deviceClassOf(1280, 800, false), "desktop");
    assert.equal(deviceClassOf(1194, 834, true), "ipad_l");
    assert.equal(deviceClassOf(834, 1194, true), "ipad_p");
    assert.equal(deviceClassOf(393, 852, true), "phone");
    assert.equal(deviceClassOf(412, 915, true), "phone");
    assert.equal(deviceClassOf(960, 600, false), "desktop"); // 1440 at 150 %
    for (const w of [320, 700, 1000, 1300, 2000]) assert.ok(DEVICE_CLASSES.includes(deviceClassOf(w, 800, true)));
  });

  it("viewport width buckets", () => {
    assert.equal(viewportWBucketOf(393), "lt600");
    assert.equal(viewportWBucketOf(834), "600_899");
    assert.equal(viewportWBucketOf(1024), "900_1099");
    assert.equal(viewportWBucketOf(1280), "1100_1439");
    assert.equal(viewportWBucketOf(1440), "1440_plus");
    for (const w of [0, 599, 600, 899, 900, 1099, 1100, 1439, 5000]) assert.ok(VIEWPORT_W_BUCKETS.includes(viewportWBucketOf(w)));
  });

  it("zoom: desktop ratio within 3 %, touch devices 100", () => {
    assert.equal(zoomBucketOf(1440, 1800, "desktop"), "80");
    assert.equal(zoomBucketOf(1440, 1440, "desktop"), "100");
    assert.equal(zoomBucketOf(1440, 960, "desktop"), "150");
    assert.equal(zoomBucketOf(1440, 1152, "desktop"), "125");
    assert.equal(zoomBucketOf(1440, 700, "desktop"), "other");
    assert.equal(zoomBucketOf(393, 200, "phone"), "100");
    assert.equal(zoomBucketOf(0, 0, "desktop"), "100");
    for (const r of [0.5, 0.8, 1, 1.33, 2]) assert.ok(ZOOM_BUCKETS.includes(zoomBucketOf(1000 * r, 1000, "desktop")));
  });

  it("app_build: 7 hex characters of the commit, else local", () => {
    assert.equal(appBuildOf("ABCDEF1234567890"), "abcdef1");
    assert.equal(appBuildOf(undefined), "local");
    assert.equal(appBuildOf("not-a-sha"), "local");
  });

  it("server fallback: neutral values, no browser reads", () => {
    const p = currentSuperProps(true, "member");
    assert.equal(p.signed_in, true);
    assert.equal(p.member_state, "member");
    assert.equal(p.device_class, "desktop");
    assert.equal(p.is_pwa, false);
    assert.deepEqual(Object.keys(p).sort(), [
      "app_build",
      "app_env",
      "device_class",
      "is_pwa",
      "member_state",
      "signed_in",
      "viewport_w_bucket",
      "zoom_bucket",
    ]);
  });

  it("regression: member-state-unknown-at-first-capture (fix-r29): init knows the state from the page or from the last load", () => {
    // The page's own knowledge (the identify island's seeded viewer) wins.
    assert.equal(initialMemberState(true, "free", "member"), "member");
    // No viewer on this page: what PostHog persisted for this signed-in browser (the old word `none` reads as `free`).
    assert.equal(initialMemberState(true, "trial", "unknown"), "trial");
    assert.equal(initialMemberState(true, "none", "unknown"), "free");
    // Signed out, or nothing usable persisted: unknown.
    assert.equal(initialMemberState(false, "member", "unknown"), "unknown");
    assert.equal(initialMemberState(true, undefined, "unknown"), "unknown");
    assert.equal(initialMemberState(true, "paid", "unknown"), "unknown");
    noteMemberState("trial");
    assert.equal(notedMemberState(), "trial");
    assert.equal(initialMemberState(false, undefined), "trial");
    noteMemberState("unknown");
    assert.deepEqual([...MEMBER_STATES], ["unknown", "member", "trial", "free"]);
  });
});
