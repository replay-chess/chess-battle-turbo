// The dispatcher's PostHog server events (phase-10 plan §10.1 `notification_sent {kind, channel, lagSec}` and
// `notification_failed {kind, channel, code}`, §9.5 "Reminder punctuality": lagSec = send time − the minute the row was
// due). Every event built here passes the registry and the PII guard exactly as the worker's client checks it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RecordingProductEvents } from "../obs/posthog";
import { deliveryEvents, deliveryMetrics } from "./dispatcher";

const DUE = Date.parse("2026-12-02T13:30:00Z");

describe("delivery events", () => {
  it("SENT → notification_sent per medium with the lag since the row was due", () => {
    const out = deliveryEvents({ kind: "MISTAKES_DUE", dueAtMs: DUE }, { push: { status: "SENT", error: null }, email: { status: "SENT", error: null } }, DUE + 84_400);
    assert.deepEqual(out, [
      { event: "notification_sent", props: { kind: "MISTAKES_DUE", channel: "push", lagSec: 84 } },
      { event: "notification_sent", props: { kind: "MISTAKES_DUE", channel: "email", lagSec: 84 } },
    ]);
  });

  it("FAILED → notification_failed with a snake_case code; deferrals, retries and skips report nothing", () => {
    assert.deepEqual(deliveryEvents({ kind: "PAYMENT_FAILED", dueAtMs: DUE }, { push: { status: "FAILED", error: "gone_410" }, email: { status: "PENDING", error: "email_503" } }, DUE), [
      { event: "notification_failed", props: { kind: "PAYMENT_FAILED", channel: "push", code: "gone_410" } },
    ]);
    assert.deepEqual(deliveryEvents({ kind: "ACCOUNT", dueAtMs: DUE }, { email: { status: "FAILED", error: "email_Validation Error!" } }, DUE)[0]!.props, {
      kind: "ACCOUNT",
      channel: "email",
      code: "email_validation_error_",
    });
    assert.deepEqual(deliveryEvents({ kind: "ACCOUNT", dueAtMs: DUE }, { email: { status: "FAILED", error: null } }, DUE)[0]!.props, { kind: "ACCOUNT", channel: "email", code: "failed" });
    assert.deepEqual(deliveryEvents({ kind: "WEEKLY_PROGRESS", dueAtMs: DUE }, { push: { status: "SKIPPED", error: "no_device" }, email: { status: "PENDING", error: "quiet_hours" } }, DUE), []);
    assert.deepEqual(deliveryEvents({ kind: "TEST", dueAtMs: DUE }, {}, DUE), []);
  });

  it("lagSec is never negative and is capped at the registry's 7 days", () => {
    const early = deliveryEvents({ kind: "CHALLENGE", dueAtMs: DUE }, { push: { status: "SENT", error: null } }, DUE - 5_000)[0]!;
    assert.equal(early.event === "notification_sent" && early.props.lagSec, 0);
    const late = deliveryEvents({ kind: "CHALLENGE", dueAtMs: DUE }, { push: { status: "SENT", error: null } }, DUE + 30 * 86_400_000)[0]!;
    assert.equal(late.event === "notification_sent" && late.props.lagSec, 7 * 86_400);
  });

  it("every event passes the registry and the PII guard (the worker's PostHog client refuses nothing)", () => {
    const events = new RecordingProductEvents();
    const cases = [
      deliveryEvents({ kind: "REVIEW_READY", dueAtMs: DUE }, { push: { status: "SENT", error: null }, email: { status: "FAILED", error: "email_422" } }, DUE + 2_000),
      deliveryEvents({ kind: "TRIAL_ENDING", dueAtMs: DUE }, { email: { status: "FAILED", error: "push_fetch failed: ECONNRESET 10.0.0.1" } }, DUE),
    ].flat();
    for (const e of cases) events.capture(e.event, "cuser000000000000000001", e.props as never);
    assert.deepEqual(events.refused, []);
    assert.equal(events.events.length, 3);
  });

  // verify-1 M10 (plan §10.2): the delivery metrics of one settled row.
  it("deliveryMetrics: a result per medium (sent, failed, skipped, retry, deferred) and the lag of each send", () => {
    assert.deepEqual(
      deliveryMetrics({ kind: "MISTAKES_DUE", dueAtMs: DUE }, { push: { status: "SENT", attempted: true }, email: { status: "PENDING", attempted: true } }, DUE + 12_400),
      [
        { kind: "count", name: "notify.push.result", value: 1, attributes: { status: "sent" } },
        { kind: "distribution", name: "notify.lag_s", value: 12, attributes: { kind: "MISTAKES_DUE" } },
        { kind: "count", name: "notify.email.result", value: 1, attributes: { status: "retry" } },
      ],
    );
    assert.deepEqual(
      deliveryMetrics({ kind: "WEEKLY_PROGRESS", dueAtMs: DUE }, { push: { status: "SKIPPED", attempted: false }, email: { status: "PENDING", attempted: false } }, DUE).map((m) => m.attributes.status),
      ["skipped", "deferred"],
    );
    assert.deepEqual(deliveryMetrics({ kind: "TEST", dueAtMs: DUE }, { push: { status: "FAILED", attempted: true } }, DUE).map((m) => m.attributes.status), ["failed"]);
  });
});
