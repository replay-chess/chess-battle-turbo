// Server telemetry (phase-07 plan §10.1): events are validated against the closed registry schemas before they leave
// (a wrong or extra property, e.g. text, drops the event), carry `app_env`, and go to the sink seam in tests.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadSentry, resetSentryForTests } from "@/lib/sentry/lazy";
import { captureCoachServerEvent, reportBreakerTripped, reportZeroCacheRead, setCoachEventSink, ZERO_CACHE_READ_SAMPLE } from "./telemetry.server";

describe("captureCoachServerEvent", () => {
  it("sends a valid event with app_env to the sink", async () => {
    const got: unknown[] = [];
    const restore = setCoachEventSink((event, properties, distinctId) => got.push({ event, properties, distinctId }));
    try {
      assert.equal(await captureCoachServerEvent("coach_hint_served", { level: 2, source: "llm", cached: false }, "cuser000000000000000000001"), true);
      assert.equal(await captureCoachServerEvent("coach_quota_reached", { scope: "day", period: "trial" }, "cuser000000000000000000001"), true);
    } finally {
      restore();
    }
    assert.equal(got.length, 2);
    assert.ok(["local", "dev", "test", "production"].includes((got[0] as { properties: { app_env: string } }).properties.app_env));
    assert.deepEqual(got[0], {
      event: "coach_hint_served",
      properties: { level: 2, source: "llm", cached: false, app_env: (got[0] as { properties: { app_env: string } }).properties.app_env },
      distinctId: "cuser000000000000000000001",
    });
  });

  it("drops an event with an unknown property (no text can slip through)", async () => {
    const got: unknown[] = [];
    const restore = setCoachEventSink((e) => got.push(e));
    try {
      const bad = { level: 1, source: "template", cached: true, text: "Look at your rook on f1." } as unknown as Parameters<typeof captureCoachServerEvent<"coach_hint_served">>[1];
      assert.equal(await captureCoachServerEvent("coach_hint_served", bad, "cuser000000000000000000001"), false);
    } finally {
      restore();
    }
    assert.deepEqual(got, []);
  });

  it("the breaker report converts µUSD to USD", async () => {
    const got: { properties: Record<string, unknown> }[] = [];
    const restore = setCoachEventSink((event, properties) => got.push({ properties }));
    try {
      await reportBreakerTripped({ spentMicroUsd: 5_250_000, budgetMicroUsd: 5_000_000, distinctId: "cuser000000000000000000001" });
    } finally {
      restore();
    }
    assert.equal(got[0]?.properties.spendUsd, 5.25);
    assert.equal(got[0]?.properties.budgetUsd, 5);
  });
});

describe("reportZeroCacheRead (plan §9.1, §10.2, R13)", () => {
  it("a thread's later message with caching on and 0 cache reads raises a sampled Sentry warning; nothing else does", async () => {
    const captures: { message: string; level: unknown; tags: unknown }[] = [];
    const sdk = { captureMessage: (message: string, ctx: { level: unknown; tags: unknown }) => void captures.push({ message, level: ctx.level, tags: ctx.tags }) };
    const savedDsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://public@sentry.invalid/1";
    resetSentryForTests();
    try {
      assert.ok(await loadSentry(async () => sdk as never));
      const miss = { provider: "openrouter", promptCache: true, historyPairs: 1, promptTokens: 1800, cacheReadTokens: 0, model: "vendor/model-a" };
      const sampledIn = () => ZERO_CACHE_READ_SAMPLE / 2;
      const sampledOut = () => ZERO_CACHE_READ_SAMPLE;
      assert.equal(reportZeroCacheRead(miss, sampledIn), true);
      assert.deepEqual(captures, [{ message: "coach.zero_cache_read", level: "warning", tags: { model: "vendor/model-a" } }]);
      assert.equal(reportZeroCacheRead(miss, sampledOut), false, "sampled");
      assert.equal(reportZeroCacheRead({ ...miss, historyPairs: 0 }, sampledIn), false, "a thread's first message has nothing cached yet");
      assert.equal(reportZeroCacheRead({ ...miss, cacheReadTokens: 1200 }, sampledIn), false, "a cache hit");
      assert.equal(reportZeroCacheRead({ ...miss, promptCache: false }, sampledIn), false, "COACH_PROMPT_CACHE=off");
      assert.equal(reportZeroCacheRead({ ...miss, provider: "mock" }, sampledIn), false, "the mock's tokens are estimates");
      assert.equal(reportZeroCacheRead({ ...miss, promptTokens: 0 }, sampledIn), false, "no usage reported");
      assert.equal(captures.length, 1);
    } finally {
      resetSentryForTests();
      if (savedDsn === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
      else process.env.NEXT_PUBLIC_SENTRY_DSN = savedDsn;
    }
  });
});
