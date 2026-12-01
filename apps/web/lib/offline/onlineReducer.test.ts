// lib/offline/onlineReducer.ts (phase-11 plan §12.1, §8.9): the offline event, probe success and failure on P1's
// envelope (`json.data.ok`), the captive portal (two failures in a row while navigator.onLine), back_online for 4 s,
// and the 15 s automatic retry.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BACK_ONLINE_MS,
  healthOk,
  initialOnlineState,
  isOnlineStatus,
  mmss,
  onlineReducer,
  probeDue,
  RETRY_EVERY_MS,
  secondsToRetry,
  type OnlineEvent,
  type OnlineState,
} from "./onlineReducer";

const run = (s: OnlineState, ...events: OnlineEvent[]) => events.reduce(onlineReducer, s);

describe("onlineReducer", () => {
  it("starts from navigator.onLine", () => {
    assert.equal(initialOnlineState(true, 0).status, "online");
    const off = initialOnlineState(false, 1000);
    assert.equal(off.status, "offline");
    assert.equal(off.offlineSince, 1000);
    assert.equal(off.nextProbeAt, 1000 + RETRY_EVERY_MS);
  });

  it("an offline event is offline at once, with the 15 s retry", () => {
    const s = run(initialOnlineState(true, 0), { type: "browser_offline", at: 500 });
    assert.equal(s.status, "offline");
    assert.equal(isOnlineStatus(s.status), false);
    assert.equal(secondsToRetry(s, 500), 15);
    assert.equal(probeDue(s, 500 + RETRY_EVERY_MS - 1), false);
    assert.equal(probeDue(s, 500 + RETRY_EVERY_MS), true);
  });

  it("online event → checking; a good probe → back_online for 4 s, then online", () => {
    let s = run(initialOnlineState(false, 0), { type: "browser_online", at: 3000 });
    assert.equal(s.status, "checking");
    assert.equal(isOnlineStatus(s.status), false, "checking still counts as offline");
    s = run(s, { type: "probe_ok", at: 3200 });
    assert.equal(s.status, "back_online");
    assert.equal(s.offlineSince, null);
    s = run(s, { type: "tick", at: 3200 + BACK_ONLINE_MS - 1 });
    assert.equal(s.status, "back_online");
    s = run(s, { type: "tick", at: 3200 + BACK_ONLINE_MS });
    assert.equal(s.status, "online");
  });

  it("a failed probe while offline stays offline and restarts the 15 s timer", () => {
    let s = run(initialOnlineState(false, 0), { type: "probe_start", at: 15_000 });
    assert.equal(s.status, "checking");
    assert.equal(run(s, { type: "probe_start", at: 15_001 }), s, "no second probe while one runs");
    s = run(s, { type: "probe_failed", at: 16_400 });
    assert.equal(s.status, "offline");
    assert.equal(s.offlineSince, 0, "the offline duration keeps its start");
    assert.equal(s.nextProbeAt, 16_400 + RETRY_EVERY_MS);
  });

  it("captive portal: navigator says online but two probes in a row fail → offline", () => {
    let s = run(initialOnlineState(true, 0), { type: "probe_start", at: 1 }, { type: "probe_failed", at: 2 });
    assert.equal(s.status, "online");
    assert.equal(s.failures, 1);
    s = run(s, { type: "probe_start", at: 3 }, { type: "probe_ok", at: 4 });
    assert.equal(s.failures, 0, "a good probe resets the count");
    s = run(s, { type: "probe_start", at: 5 }, { type: "probe_failed", at: 6 }, { type: "probe_start", at: 7 }, { type: "probe_failed", at: 8 });
    assert.equal(s.status, "offline");
  });

  it("an online state ignores browser_online and probe_ok", () => {
    const s = initialOnlineState(true, 0);
    assert.equal(run(s, { type: "browser_online", at: 1 }), s);
    assert.equal(run(s, { type: "probe_start", at: 1 }, { type: "probe_ok", at: 2 }).status, "online");
  });

  it("reads P1's health envelope", () => {
    assert.equal(healthOk(200, { data: { ok: true, buildId: "x" } }), true);
    assert.equal(healthOk(200, { data: { ok: false } }), false);
    assert.equal(healthOk(200, { ok: true }), false);
    assert.equal(healthOk(503, { data: { ok: true } }), false);
    assert.equal(healthOk(200, "<html>captive portal</html>"), false);
    assert.equal(healthOk(200, null), false);
  });

  it("formats the timer", () => {
    assert.equal(mmss(15), "0:15");
    assert.equal(mmss(0), "0:00");
    assert.equal(mmss(75), "1:15");
  });
});
