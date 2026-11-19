// trackCoach (phase-07 plan §10.1): typed against the registry, never throws, skips PostHog on /dev demos; the helpers
// build props the registry accepts and the PII guard passes.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { findPii, parseEvent } from "@repo/analytics";
import { coachOpenSource, coachPlyBucket, coachRateLimitedProps, messageAgeSec, trackCoach } from "./coach-events";

type SinkWindow = { location: { pathname: string } };
const g = globalThis as unknown as { window?: SinkWindow };

afterEach(() => {
  delete g.window;
});

describe("trackCoach", () => {
  it("never throws, on the server, on a /dev demo or in a browser without PostHog", () => {
    assert.doesNotThrow(() => trackCoach("coach_in_flight", {}));
    g.window = { location: { pathname: "/dev/ui/coach" } };
    assert.doesNotThrow(() => trackCoach("coach_stopped", { afterMs: 1_200, sentencesShown: 2 }));
    g.window = { location: { pathname: "/review/cm3k9x2p10007slzpqa8hd4fe/coach" } };
    assert.doesNotThrow(() => trackCoach("coach_fallback_shown", { reason: "unverified" }));
  });

  it("the registry accepts what the helpers build, and the PII guard passes it", () => {
    const opened = {
      source: coachOpenSource("moment"),
      scope: "game",
      hasExplain: true,
      ply: coachPlyBucket(36),
      threadMessages: 0,
      quotaState: "ok",
    } as const;
    const limited = coachRateLimitedProps("fair_use_limit", "month", 1_234.4);
    const burst = coachRateLimitedProps("rate_limited", null, 30);
    for (const [name, props] of [
      ["coach_opened", opened],
      ["coach_rate_limited", limited],
      ["coach_rate_limited", burst],
      ["coach_copy", { messageAgeSec: messageAgeSec("2026-11-18T10:00:00.000Z", Date.parse("2026-11-18T10:01:05.500Z")) }],
      ["coach_explain_clicked", { ply: coachPlyBucket(36), judgement: "miss", cached: false }],
    ] as const) {
      assert.deepEqual(parseEvent(name, props), { ok: true }, name);
      assert.deepEqual(findPii(props, ["tal_fan_77", "Qd2"]), [], name);
    }
    assert.deepEqual(burst, { code: "rate_limited", scope: "burst", retryAfterSec: 30 });
    assert.deepEqual(limited, { code: "fair_use_limit", scope: "month", retryAfterSec: 1_234 });
  });

  it("helpers", () => {
    assert.equal(coachOpenSource("phone_topbar"), "phone_topbar");
    assert.equal(coachOpenSource("javascript:alert(1)"), "direct");
    assert.equal(coachOpenSource(null), "direct");
    assert.equal(coachPlyBucket(0), 0);
    assert.equal(coachPlyBucket(39), 30);
    assert.equal(coachPlyBucket(5_000), 1_200);
    assert.equal(messageAgeSec("not a date", 0), 0);
    assert.equal(messageAgeSec(10_000, 5_000), 0, "a clock behind the server never goes negative");
  });
});
