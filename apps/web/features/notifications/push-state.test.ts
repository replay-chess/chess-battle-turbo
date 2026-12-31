// push-state.ts (phase-10 plan §4.10 state table): the detection order, the push switches, the silent re-subscribe
// and the browser reader.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isIosUserAgent, needsSilentResubscribe, pushStateOf, pushSwitchesEnabled, readPushEnv, type PushEnv } from "./push-state";

const desktop: PushEnv = { ios: false, standalone: false, serviceWorker: true, pushManager: true, notification: true, permission: "default" };
const none = { subscribed: false, known: false, asking: false };

describe("pushStateOf", () => {
  it("pending before the browser was read", () => assert.equal(pushStateOf(null, none), "pending"));
  it("push_off by default", () => assert.equal(pushStateOf(desktop, none), "push_off"));
  it("enabled only with permission, a subscription and the server's row", () => {
    const granted = { ...desktop, permission: "granted" as const };
    assert.equal(pushStateOf(granted, { subscribed: true, known: true, asking: false }), "enabled");
    assert.equal(pushStateOf(granted, { subscribed: true, known: false, asking: false }), "push_off");
    assert.equal(pushStateOf(granted, { subscribed: false, known: false, asking: false }), "push_off");
  });
  it("denied wins over asking and a subscription", () => {
    assert.equal(pushStateOf({ ...desktop, permission: "denied" }, { subscribed: true, known: true, asking: true }), "denied");
  });
  it("asking while the browser's dialog is open", () => assert.equal(pushStateOf(desktop, { ...none, asking: true }), "asking"));
  it("iOS outside the Home Screen app, or without PushManager → ios_install (before unsupported)", () => {
    assert.equal(pushStateOf({ ...desktop, ios: true, standalone: false }, none), "ios_install");
    assert.equal(pushStateOf({ ...desktop, ios: true, standalone: true, pushManager: false }, none), "ios_install");
    assert.equal(pushStateOf({ ...desktop, ios: true, standalone: true, permission: "granted" }, { subscribed: true, known: true, asking: false }), "enabled");
  });
  it("unsupported without a service worker, PushManager or Notification elsewhere", () => {
    assert.equal(pushStateOf({ ...desktop, serviceWorker: false }, none), "unsupported");
    assert.equal(pushStateOf({ ...desktop, pushManager: false }, none), "unsupported");
    assert.equal(pushStateOf({ ...desktop, notification: false, permission: null }, none), "unsupported");
  });
  it("push switches only when enabled", () => {
    assert.equal(pushSwitchesEnabled("enabled"), true);
    for (const s of ["pending", "push_off", "denied", "ios_install", "unsupported", "asking"] as const) assert.equal(pushSwitchesEnabled(s), false);
  });
});

describe("needsSilentResubscribe", () => {
  const granted = { ...desktop, permission: "granted" as const };
  it("granted without a known subscription, once the list is loaded", () => {
    assert.equal(needsSilentResubscribe(granted, { subscribed: false, known: false }, true), true);
    assert.equal(needsSilentResubscribe(granted, { subscribed: true, known: false }, true), true);
    assert.equal(needsSilentResubscribe(granted, { subscribed: true, known: true }, true), false);
    assert.equal(needsSilentResubscribe(granted, { subscribed: false, known: false }, false), false);
  });
  it("never without permission, on iOS Safari tabs or without push support", () => {
    assert.equal(needsSilentResubscribe(desktop, { subscribed: false, known: false }, true), false);
    assert.equal(needsSilentResubscribe({ ...granted, ios: true }, { subscribed: false, known: false }, true), false);
    assert.equal(needsSilentResubscribe({ ...granted, pushManager: false }, { subscribed: false, known: false }, true), false);
  });
  it("never after Turn off on this device (the permission stays granted)", () => {
    assert.equal(needsSilentResubscribe(granted, { subscribed: false, known: false }, true, true), false);
    assert.equal(needsSilentResubscribe(granted, { subscribed: false, known: false }, true, false), true);
  });
});

describe("readPushEnv", () => {
  it("reads support, permission and standalone", () => {
    const env = readPushEnv(
      { serviceWorker: {}, userAgent: "Mozilla/5.0 (Windows NT 10.0)", maxTouchPoints: 0 },
      { PushManager: function PushManager() {}, Notification: { permission: "granted" }, matchMedia: () => ({ matches: true }) },
    );
    assert.deepEqual(env, { ios: false, standalone: true, serviceWorker: true, pushManager: true, notification: true, permission: "granted" });
  });
  it("an iPhone Safari tab without push APIs", () => {
    const env = readPushEnv({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", maxTouchPoints: 5 }, { matchMedia: () => ({ matches: false }) });
    assert.deepEqual(env, { ios: true, standalone: false, serviceWorker: false, pushManager: false, notification: false, permission: null });
  });
  it("iPadOS Safari's desktop user agent counts as iOS", () => {
    assert.equal(isIosUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5), true);
    assert.equal(isIosUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0), false);
  });
});
