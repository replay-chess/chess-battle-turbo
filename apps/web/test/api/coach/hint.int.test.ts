/**
 * CO-6 POST /api/coach/hint on a real Postgres (phase-07 plan §5.7, §8.12, §8.9, §12.3): the template wording for the
 * G-01 position (no statement at all, `private, no-store`, never `max-age`), the 422s, the `coach-hint` limiter
 * (30 / 60) on the real buckets table; with `coach-hint-llm` and the mock provider (COACH_LLM_PROVIDER=mock): the
 * breaker read, the verified wording, and its cost charged in `after()` as the member's background spend on their local
 * day and the org-wide UTC day; with the breaker tripped (today's spend row at its budget): the template, no model call,
 * no charge, and one `coach_breaker_tripped` report.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { after, before, describe, it } from "node:test";
import { CoachHintResponse } from "@repo/contracts/http/coach";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { Prisma } from "@repo/db";
import { effectiveLimits } from "@/lib/coach/limits.server";
import { chatChargeSql } from "@/lib/coach/quota.server";
import { setCoachEventSink } from "@/lib/coach/telemetry.server";
import { assertNoMaxAge, coachWorld, type Member } from "./coach-world";

const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const G01_36 = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";
const Ok = ok(CoachHintResponse);
const LLM_FLAGS = "coach:on,coach-hint-llm:on";

describe("CO-6 hint (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = coachWorld(url ?? "");
  let owner: Member;
  const events: { event: string; properties: Record<string, unknown> }[] = [];
  let restoreSink: () => void;
  const saved = { provider: process.env.COACH_LLM_PROVIDER, prices: process.env.COACH_MODEL_PRICES };

  before(async () => {
    await w.setup();
    owner = await w.member("hint-owner", { timeZone: "Asia/Kolkata" });
    restoreSink = setCoachEventSink((event, properties) => events.push({ event, properties }));
    process.env.COACH_LLM_PROVIDER = "mock";
    process.env.COACH_MODEL_PRICES = JSON.stringify({ mock: { prompt: 1, completion: 4 } });
  });
  after(async () => {
    restoreSink();
    for (const [k, v] of [["COACH_LLM_PROVIDER", saved.provider], ["COACH_MODEL_PRICES", saved.prices]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await w.teardown();
  });

  const hint = (body: unknown, init: Parameters<typeof w.call>[4] = {}) => w.call("hint", "POST", "/api/coach/hint", owner, { body, ...init });
  const usageRow = async (day: string) =>
    (await w.db.$queryRaw<{ bg: number; q: number }[]>(Prisma.sql`SELECT "bgCostMicroUsd" AS bg, questions AS q FROM coach_usage_days WHERE "userId" = ${owner.id} AND day = ${day}::date`))[0] ?? null;
  const spendRow = async (day: string) =>
    (await w.db.$queryRaw<{ bg: bigint; answers: number }[]>(Prisma.sql`SELECT "bgCostMicroUsd" AS bg, answers FROM coach_spend_days WHERE day = ${day}::date`))[0] ?? null;

  it("template wording at both levels, with no statement and no max-age", async () => {
    const one = await hint({ fen: G01_36, level: 1, bestUci: "f1f5", pv: [] });
    assert.equal(one.res.status, 200);
    assert.equal(one.res.headers.get("cache-control"), "private, no-store");
    assertNoMaxAge(one.res, "CO-6");
    assert.equal(one.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 0);
    assert.deepEqual(Ok.parse(await one.json()).data, { text: "Look at your rook on f1.", verified: true, highlight: ["f1"] });
    const two = await hint({ fen: G01_36, level: 2, bestUci: "f1f5", pv: ["f1f5", "g3h2", "g1h1"] });
    assert.deepEqual(Ok.parse(await two.json()).data, { text: "Rxf5 wins the loose bishop on f5.", verified: true, highlight: ["f1", "f5"] });
    await w.runAfter(two.recorded);
    assert.deepEqual(events.at(-1), { event: "coach_hint_served", properties: { level: 2, source: "template", cached: false, app_env: events.at(-1)?.properties.app_env } });
  });

  it("without the AI permission an app's hint keeps the template text and calls no model (docs/native R16)", async () => {
    const body = { fen: G01_36, level: 2, bestUci: "f1f5", pv: ["f1f5", "g3h2", "g1h1"] };
    const r = await hint(body, { flags: LLM_FLAGS, headers: { "x-rc-client": "android/1.0.0 (1)" } });
    assert.equal(r.res.status, 200);
    assert.deepEqual(Ok.parse(await r.json()).data, { text: "Rxf5 wins the loose bishop on f5.", verified: true, highlight: ["f1", "f5"] });
    await w.runAfter(r.recorded);
    assert.deepEqual([events.at(-1)!.event, events.at(-1)!.properties.source], ["coach_hint_served", "template"]);
  });

  it("422 illegal_position / illegal_moves; 400 on a bad body", async () => {
    const bad = await hint({ fen: "not a fen at all", level: 1, bestUci: "e2e4", pv: [] });
    assert.equal(bad.res.status, 422);
    assert.equal(ErrorEnvelope.parse(await bad.json()).error.code, "illegal_position");
    const illegal = await hint({ fen: G01_36, level: 2, bestUci: "f1f7", pv: [] });
    assert.equal(illegal.res.status, 422);
    assert.equal(ErrorEnvelope.parse(await illegal.json()).error.code, "illegal_moves");
    for (const body of [{ fen: G01_36, level: 3, bestUci: "f1f5", pv: [] }, { fen: G01_36, level: 1, bestUci: "f1", pv: [] }, { fen: G01_36, level: 1, bestUci: "f1f5", pv: Array(7).fill("f1f5") }]) {
      assert.equal((await hint(body)).res.status, 400, JSON.stringify(body));
    }
  });

  it("coach-hint-llm with the mock provider: verified wording, then the background charge on the member's local day", async () => {
    const now = new Date("2030-03-04T20:00:00Z"); // 01:30 on the 5th in Kolkata
    const r = await hint({ fen: G01_36, level: 2, bestUci: "f1f5", pv: ["f1f5"] }, { flags: LLM_FLAGS, now });
    assert.equal(r.res.status, 200, await r.res.clone().text());
    assert.equal(r.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 2, "the breaker read and the quota read");
    assert.deepEqual(Ok.parse(await r.json()).data, { text: "Rxf5 wins the loose bishop on f5.", verified: true, highlight: ["f1", "f5"] });
    const before = await spendRow("2030-03-04");
    await w.runAfter(r.recorded, now);
    assert.deepEqual(events.at(-1)?.properties, { level: 2, source: "llm", cached: false, app_env: events.at(-1)?.properties.app_env });
    const usage = await usageRow("2030-03-05");
    assert.ok(usage && usage.bg > 0, "bgCostMicroUsd on the member's local day");
    assert.equal(usage!.q, 0, "a hint is not a question");
    const spend = await spendRow("2030-03-04");
    assert.equal(Number(spend!.bg) - Number(before?.bg ?? 0), usage!.bg, "the same cost on the UTC spend day");
    assert.equal(spend!.answers, before?.answers ?? 0, "a hint is not an answer");
  });

  it("the breaker tripped: the template, no model call, no charge, one breaker report", async () => {
    const now = new Date("2031-01-15T09:00:00Z");
    await w.db.$executeRaw(Prisma.sql`
      INSERT INTO coach_spend_days (day, "chatCostMicroUsd", "bgCostMicroUsd", answers, "budgetMicroUsd") VALUES ('2031-01-15', 1000, 0, 1, 1000)
      ON CONFLICT (day) DO UPDATE SET "chatCostMicroUsd" = 1000, "budgetMicroUsd" = 1000`);
    const r = await hint({ fen: G01_36, level: 2, bestUci: "f1f5", pv: [] }, { flags: LLM_FLAGS, now });
    assert.deepEqual(Ok.parse(await r.json()).data.text, "Rxf5 wins the loose bishop on f5.");
    const n = events.length;
    await w.runAfter(r.recorded, now);
    const mine = events.slice(n);
    assert.deepEqual(mine.map((e) => e.event), ["coach_hint_served", "coach_breaker_tripped"]);
    assert.equal(mine[0]!.properties.source, "template");
    assert.equal(await usageRow("2031-01-15"), null, "nothing charged");
    const second = await hint({ fen: G01_36, level: 2, bestUci: "f1f5", pv: [] }, { flags: LLM_FLAGS, now });
    const m = events.length;
    await w.runAfter(second.recorded, now);
    assert.deepEqual(events.slice(m).map((e) => e.event), ["coach_hint_served"], "reported once per instance per day");
  });

  it("a member past the fair-use cost cap: the template, no model call, no charge (CO-3 would answer 429)", async () => {
    const capped = await w.member("hint-capped", { timeZone: "UTC" });
    const now = new Date("2030-06-10T10:00:00Z");
    // The member's own answers already cost more than the monthly cap (the product's charge writer, as CO-3 commits it).
    const tokens = { inputTokens: 900_000, outputTokens: 40_000, cacheReadTokens: 0, cacheWriteTokens: 0 };
    for (const s of chatChargeSql({ userId: capped.id, day: "2030-06-10", now, counted: true, tokens, costMicroUsd: effectiveLimits().member.costMicroUsdPerMonth + 1 })) {
      await w.db.$executeRaw(s);
    }
    const before = (await w.db.$queryRaw<{ bg: number }[]>(Prisma.sql`SELECT "bgCostMicroUsd" AS bg FROM coach_usage_days WHERE "userId" = ${capped.id} AND day = '2030-06-10'::date`))[0]!.bg;
    const r = await w.call("hint", "POST", "/api/coach/hint", capped, { body: { fen: G01_36, level: 2, bestUci: "f1f5", pv: ["f1f5"] }, flags: LLM_FLAGS, now });
    assert.equal(r.res.status, 200, "the hint still works");
    assert.equal(Ok.parse(await r.json()).data.text, "Rxf5 wins the loose bishop on f5.");
    const n = events.length;
    await w.runAfter(r.recorded, now);
    assert.equal(events.slice(n).find((e) => e.event === "coach_hint_served")?.properties.source, "template", "no model wording past the cap");
    const after_ = (await w.db.$queryRaw<{ bg: number }[]>(Prisma.sql`SELECT "bgCostMicroUsd" AS bg FROM coach_usage_days WHERE "userId" = ${capped.id} AND day = '2030-06-10'::date`))[0]!.bg;
    assert.equal(after_, before, "nothing charged");
  });

  it("the coach-hint limiter: 30 / 60 per member, then 429 with Retry-After", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await hint({ fen: G01_36, level: 1, bestUci: "f1f5", pv: [] }, { realRateLimit: true })).res.status);
    assert.deepEqual(statuses.slice(0, 30), Array(30).fill(200));
    assert.equal(statuses[30], 429);
    const r = await hint({ fen: G01_36, level: 1, bestUci: "f1f5", pv: [] }, { realRateLimit: true });
    assert.equal(r.res.headers.get("retry-after"), String(ErrorEnvelope.parse(await r.json()).error.retryAfterSec));
  });

  it("the flag off → 404", async () => {
    const r = await hint({ fen: G01_36, level: 1, bestUci: "f1f5", pv: [] }, { flags: "" });
    assert.equal(r.res.status, 404);
    const bad = await hint({ fen: G01_36, level: 3, bestUci: "f1", pv: [] }, { flags: "" });
    assert.equal(bad.res.status, 404, "the flag gate answers before validation (no 400)");
  });
});
