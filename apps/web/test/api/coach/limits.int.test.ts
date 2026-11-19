/**
 * CO-3 limits on a real Postgres (phase-07 plan D5, D6, §7.4 steps 3–4, §8.9, §12.3 "Limits"):
 *   - burst: the 6th question within 60 s → 429 `rate_limited` with `Retry-After` and `retryAfterSec` (P1's
 *     rate_limit_buckets, the real limiter); once the window has passed the next question streams;
 *   - fair use, member: the day (30), month (150) and cost ($1.50) caps → 429 `fair_use_limit` with `details.resetsAt`
 *     and `details.scope`, and `coach_quota_reached`;
 *   - fair use, trial: the trial-day (10) and trial-total (40) caps → `scope: "day"` / `"trial"` with `resetsAt` =
 *     `trialEndsAt`;
 *   - nothing is written for a refused question (no USER row, no placeholder).
 *
 * Data: usage rows in `coach_usage_days` on the member's local days (the shape the pipeline's charge writes), users
 * with `timeZone` / `trialStartedAt` / `trialEndsAt` columns, the P3 review seed's G-01 game. The window of P1's
 * limiter runs on the database clock, which `x-rc-now` cannot move: the test ends the window by moving the bucket's
 * `resetAt` into the past, which is what 60 s passing does. Skipped unless TEST_DATABASE_URL is set.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { COACH_LIMITS } from "@repo/contracts/limits";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { Prisma } from "@repo/db";
import { askWorld, g01Ask, type StreamResult } from "./ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("CO-3 limits (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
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

  const error = (r: StreamResult) => ErrorEnvelope.parse(r.json).error;

  it("burst: 5 questions a minute; the 6th → 429 rate_limited with Retry-After; after the window the next one streams", async () => {
    const m = await w.member("burst");
    const game = (await w.games(m, ["GAME"])).GAME!;
    for (let i = 0; i < COACH_LIMITS.burst.limit; i += 1) {
      const r = await w.ask(m, g01Ask(game), { realRateLimit: true });
      assert.equal(r.status, 200, `question ${i + 1}: ${r.text}`);
    }
    const limited = await w.ask(m, g01Ask(game), { realRateLimit: true });
    assert.equal(limited.status, 429);
    assert.equal(error(limited).code, "rate_limited");
    const retryAfter = Number(limited.res.headers.get("retry-after"));
    assert.ok(retryAfter >= 1 && retryAfter <= 60, String(retryAfter));
    assert.equal(error(limited).retryAfterSec, retryAfter);
    assert.equal(error(limited).details?.bucket, "coach-burst");
    const key = `rl:coach-burst:c:user_${m.ref}`;
    assert.equal(await w.db.$executeRaw(Prisma.sql`UPDATE rate_limit_buckets SET "resetAt" = (now() AT TIME ZONE 'UTC') - interval '1 second' WHERE key = ${key}`), 1);
    const again = await w.ask(m, g01Ask(game), { realRateLimit: true });
    assert.equal(again.status, 200, again.text);
  });

  it("member day cap (30): 429 fair_use_limit scope day, resets at the next local midnight; nothing written", async () => {
    const m = await w.member("cap-day", { timeZone: "Asia/Kolkata" });
    const game = (await w.games(m, ["GAME"])).GAME!;
    const now = new Date("2026-11-18T19:00:00.000Z"); // 00:30 on the 19th in Kolkata
    await w.usage(m, [{ day: "2026-11-19", questions: COACH_LIMITS.member.perDay }]);
    events = [];
    const body = g01Ask(game);
    const r = await w.ask(m, body, { now });
    assert.equal(r.status, 429);
    assert.equal(error(r).code, "fair_use_limit");
    assert.deepEqual(error(r).details, { resetsAt: "2026-11-19T18:30:00.000Z", scope: "day" });
    assert.equal(error(r).retryAfterSec, (Date.parse("2026-11-19T18:30:00.000Z") - now.getTime()) / 1000);
    assert.equal(r.res.headers.get("retry-after"), String(error(r).retryAfterSec));
    assert.equal(await w.db.coachMessage.count({ where: { clientId: body.clientId } }), 0);
    assert.deepEqual(events.find((e) => e.event === "coach_quota_reached")?.properties, { scope: "day", period: "month", app_env: "test" });
  });

  it("member month cap (150) and cost cap ($1.50): scope month / cost, resetting on the 1st (local)", async () => {
    const m = await w.member("cap-month", { timeZone: "Europe/Berlin" });
    const game = (await w.games(m, ["GAME"])).GAME!;
    const now = new Date("2026-11-18T12:00:00.000Z");
    await w.usage(m, [{ day: "2026-11-02", questions: 100 }, { day: "2026-11-10", questions: 50 }]);
    const month = await w.ask(m, g01Ask(game), { now });
    assert.equal(month.status, 429);
    assert.deepEqual(error(month).details, { resetsAt: "2026-11-30T23:00:00.000Z", scope: "month" });

    const c = await w.member("cap-cost");
    const g2 = (await w.games(c, ["GAME"])).GAME!;
    await w.usage(c, [{ day: "2026-11-03", questions: 5, chat: COACH_LIMITS.member.costMicroUsdPerMonth - 100_000, bg: 100_000 }]);
    const cost = await w.ask(c, g01Ask(g2), { now });
    assert.equal(cost.status, 429);
    assert.equal(error(cost).details?.scope, "cost");
    assert.equal(error(cost).details?.resetsAt, "2026-12-01T00:00:00.000Z");
  });

  it("trial: the trial-day cap (10) → scope day; the trial total (40) → scope trial, resetsAt = trialEndsAt", async () => {
    const startedAt = new Date("2026-11-14T08:00:00.000Z");
    const endsAt = new Date("2026-11-21T08:00:00.000Z");
    const now = new Date("2026-11-18T12:00:00.000Z");
    const day = await w.member("trial-day", { timeZone: "America/Los_Angeles", trialStartedAt: startedAt, trialEndsAt: endsAt });
    const g1 = (await w.games(day, ["GAME"])).GAME!;
    await w.usage(day, [{ day: "2026-11-18", questions: COACH_LIMITS.trial.perDay }]);
    const r1 = await w.ask(day, g01Ask(g1), { now, viewer: w.trialViewerOf(day, endsAt) });
    assert.equal(r1.status, 429);
    assert.deepEqual(error(r1).details, { resetsAt: "2026-11-19T08:00:00.000Z", scope: "day" });

    const total = await w.member("trial-total", { timeZone: "America/Los_Angeles", trialStartedAt: startedAt, trialEndsAt: endsAt });
    const g2 = (await w.games(total, ["GAME"])).GAME!;
    await w.usage(total, [{ day: "2026-11-14", questions: 10 }, { day: "2026-11-15", questions: 10 }, { day: "2026-11-16", questions: 10 }, { day: "2026-11-17", questions: 10 }]);
    const r2 = await w.ask(total, g01Ask(g2), { now, viewer: w.trialViewerOf(total, endsAt) });
    assert.equal(r2.status, 429);
    assert.deepEqual(error(r2).details, { resetsAt: endsAt.toISOString(), scope: "trial" });
  });

  it("one under the cap still streams, and the quota frame then says the cap is reached", async () => {
    const m = await w.member("cap-last");
    const game = (await w.games(m, ["GAME"])).GAME!;
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    await w.usage(m, [{ day: today, questions: COACH_LIMITS.member.perDay - 1 }]);
    const r = await w.ask(m, g01Ask(game), { now });
    assert.equal(r.status, 200, r.text);
    const quota = r.frames.find((f) => f.event === "quota");
    assert.equal(quota?.event === "quota" ? quota.data.state : null, "reached");
    assert.equal((await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "And now?" }), { now })).status, 429);
  });

  it("at the cap, a resent POST of the question that reached it (same clientId) replays its answer at no cost", async () => {
    const m = await w.member("cap-replay");
    const game = (await w.games(m, ["GAME"])).GAME!;
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    await w.usage(m, [{ day: today, questions: COACH_LIMITS.member.perDay - 1 }]);
    const body = g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss?" });
    const first = await w.ask(m, body, { now });
    assert.equal(first.status, 200, first.text);
    assert.equal((await w.usageDay(m, today)).questions, COACH_LIMITS.member.perDay, "the 30th question was counted");
    const rows = await w.db.coachMessage.count({ where: { userId: m.id } });
    events = [];
    // The response was lost on the way back; the client sends the same POST again (§7.9: one retry, same clientId).
    const again = await w.ask(m, body, { now });
    assert.equal(again.status, 200, again.text);
    assert.deepEqual(w.problems(again.frames), []);
    const metaOf = (r: StreamResult) => r.frames.find((f) => f.event === "meta")!.data as Record<string, unknown>;
    assert.deepEqual(metaOf(again), { ...metaOf(first), replay: true });
    const done = again.frames.find((f) => f.event === "done");
    assert.equal(done?.event === "done" ? done.data.counted : null, false);
    assert.equal(await w.db.coachMessage.count({ where: { userId: m.id } }), rows, "nothing written");
    assert.equal((await w.usageDay(m, today)).questions, COACH_LIMITS.member.perDay, "not counted again");
    assert.equal(events.some((e) => e.event === "coach_quota_reached"), false);
    // A new question (a new clientId) still gets the 429.
    const fresh = await w.ask(m, g01Ask(game, { kind: "typed", chipKey: undefined, question: "Why was 19.Qd2 a miss?" }), { now });
    assert.equal(fresh.status, 429);
    assert.equal(error(fresh).code, "fair_use_limit");
  });
});
