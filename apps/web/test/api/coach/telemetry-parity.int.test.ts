/**
 * Telemetry parity on a real Postgres (phase-07 plan §10.1, §12.3 "Telemetry parity"; AP-15: the SLO and cost
 * sources are on the server): the `coach_answer_completed` server event's `{verified, regenerated, firstSentenceMs,
 * costMicroUsd, counted}` equal the stored `coach_messages` row and the `coach_usage_days` increment, for a verified
 * answer, a regenerate, a fallback and a client stop; the event carries no text (lengths, counts and enums only).
 *
 * Data: answers produced by CO-3 on the P3 review seed's G-01 game; the server event sink is the coach telemetry's
 * test seam (an outside party: PostHog). Skipped unless TEST_DATABASE_URL is set.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { coachServerEvents } from "@repo/analytics";
import { askWorld, frameOf, g01Ask, type StreamInit } from "./ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("coach telemetry parity (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  let events: { event: string; properties: Record<string, unknown> }[] = [];
  let restoreSink: () => void = () => undefined;

  before(async () => {
    await w.setup();
    const { setCoachEventSink } = await import("@/lib/coach/telemetry.server");
    restoreSink = setCoachEventSink((event, properties) => events.push({ event, properties }));
  });
  after(async () => {
    restoreSink();
    await w.teardown();
  });

  const cases: [string, StreamInit, string][] = [
    ["verified", {}, "Why was 19.Qd2 a miss?"],
    ["regenerated", { fault: "unverified_once" }, "Why was 19.Qd2 a miss? (2)"],
    ["fallback", { fault: "unverified_twice", faultAt: 0 }, "Why was 19.Qd2 a miss? (3)"],
    ["truncated", { fault: "unverified_twice", faultAt: 2 }, "Why was 19.Qd2 a miss? (4)"],
  ];

  for (const [label, init, question] of cases) {
    it(`${label}: the event equals the row and the usage increment`, async () => {
      const m = await w.member(`tel-${label}`);
      const game = (await w.games(m, ["GAME"])).GAME!;
      const day = new Date().toISOString().slice(0, 10);
      const before = await w.usageDay(m, day);
      events = [];
      const r = await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question }), init);
      const row = await w.coachRow(frameOf(r.frames, "meta")!.data.coachMessageRef);
      const usage = await w.usageDay(m, day);
      const ev = events.find((e) => e.event === "coach_answer_completed")?.properties;
      assert.ok(ev, "the event was sent after the stream");
      coachServerEvents.coach_answer_completed.parse(Object.fromEntries(Object.entries(ev).filter(([k]) => k !== "app_env")));
      assert.equal(ev.verified, row.verified);
      assert.equal(ev.regenerated, row.regenerated);
      assert.equal(ev.firstSentenceMs, row.firstSentenceMs);
      assert.equal(ev.costMicroUsd, row.costMicroUsd);
      assert.equal(ev.latencyMs, row.latencyMs);
      assert.equal(ev.inputTokens, row.inputTokens);
      assert.equal(ev.outputTokens, row.outputTokens);
      assert.deepEqual(ev.failedRules, row.failedRules);
      assert.equal(ev.counted, usage.questions - before.questions === 1);
      assert.equal(usage.chatCostMicroUsd - before.chatCostMicroUsd, row.costMicroUsd);
      assert.equal(ev.status, row.status.toLowerCase());
      assert.equal(ev.model, row.model);
      for (const v of Object.values(ev)) if (typeof v === "string") assert.ok(!v.includes("19.Qd2") && !v.includes("/"), `text in ${v}`);
    });
  }

  it("a client stop: aborted, stopSource client, counted as stored (round 9: a chess claim was shown), the cost recorded on both sides", async () => {
    const m = await w.member("tel-stop");
    const game = (await w.games(m, ["GAME"])).GAME!;
    const day = new Date().toISOString().slice(0, 10);
    events = [];
    const ac = new AbortController();
    const r = await w.ask(m, g01Ask(game), { fault: "slow", signal: ac.signal, onFrame: (f) => void (f.event === "sentence" && ac.abort()) });
    const row = await w.coachRow(frameOf(r.frames, "meta")!.data.coachMessageRef);
    const ev = events.find((e) => e.event === "coach_answer_completed")!.properties;
    assert.equal(ev.status, "aborted");
    assert.equal(ev.stopSource, "client");
    assert.equal(ev.counted, (await w.usageDay(m, day)).questions === 1);
    assert.equal(ev.costMicroUsd, row.costMicroUsd);
    assert.equal((await w.usageDay(m, day)).chatCostMicroUsd, row.costMicroUsd);
  });
});
