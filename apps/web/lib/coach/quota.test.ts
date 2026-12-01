// Fair-use quota (phase-07 plan §8.9, §12.1 `quota.test.ts`): local days in Asia/Kolkata, America/Los_Angeles and
// across DST changes, the month rollover, the trial period (day cap, total, cost, resetsAt = trialEndsAt, a trial
// across a month boundary), the states ok / low / reached / ended with their footer labels, the precedence between
// scopes reached at once, and the env overrides through limits.server.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COACH_LIMITS } from "@repo/contracts/limits";
import { CoachQuota } from "@repo/contracts/http/coach";
import { effectiveLimits } from "./limits.server";
import {
  addDays,
  bgChargeSql,
  chatChargeSql,
  computeQuota,
  fairUseError,
  localDay,
  monthStartOf,
  nextLocalMidnight,
  nextMonthStartOf,
  quotaSubjectOf,
  usageRowsOf,
  zonedMidnight,
  zoneOf,
  type QuotaSubject,
  type UsageRow,
} from "./quota.server";
import { viewerFixture } from "../../test/helpers/route-harness";

const L = effectiveLimits({});
const member = (timeZone: string): QuotaSubject => ({ timeZone, member: true, trial: null });
const trialist = (timeZone: string, startedAt: string, endsAt: string): QuotaSubject => ({
  timeZone,
  member: true,
  trial: { startedAt: new Date(startedAt), endsAt: new Date(endsAt) },
});
const row = (day: string, questions: number, chat = 0, bg = 0): UsageRow => ({ day, questions, chatCostMicroUsd: chat, bgCostMicroUsd: bg });
const quota = (now: string, subject: QuotaSubject, rows: UsageRow[], limits = L) => {
  const r = computeQuota({ now: new Date(now), subject, rows, limits });
  CoachQuota.parse(r.quota);
  return r;
};

describe("local days and resets", () => {
  it("Asia/Kolkata: the local day starts at 18:30 UTC", () => {
    assert.equal(localDay(new Date("2026-11-17T18:29:59Z"), "Asia/Kolkata"), "2026-11-17");
    assert.equal(localDay(new Date("2026-11-17T18:30:00Z"), "Asia/Kolkata"), "2026-11-18");
    assert.equal(nextLocalMidnight(new Date("2026-11-17T19:00:00Z"), "Asia/Kolkata").toISOString(), "2026-11-18T18:30:00.000Z");
    assert.equal(zonedMidnight("2026-12-01", "Asia/Kolkata").toISOString(), "2026-11-30T18:30:00.000Z");
  });

  it("America/Los_Angeles: the evening is still yesterday in UTC terms", () => {
    assert.equal(localDay(new Date("2026-11-18T07:30:00Z"), "America/Los_Angeles"), "2026-11-17");
    assert.equal(nextLocalMidnight(new Date("2026-11-18T07:30:00Z"), "America/Los_Angeles").toISOString(), "2026-11-18T08:00:00.000Z");
  });

  it("across DST: spring forward (a 23-hour day) and fall back (a 25-hour day)", () => {
    // 2026-03-08 01:00 PST → the next midnight is 2026-03-09 00:00 PDT (07:00 UTC).
    assert.equal(nextLocalMidnight(new Date("2026-03-08T09:00:00Z"), "America/Los_Angeles").toISOString(), "2026-03-09T07:00:00.000Z");
    assert.equal(zonedMidnight("2026-03-08", "America/Los_Angeles").toISOString(), "2026-03-08T08:00:00.000Z");
    // 2026-10-31 23:30 PDT → 2026-11-01 00:00 PDT (07:00 UTC); after the fall back, 2026-11-02 00:00 PST (08:00 UTC).
    assert.equal(nextLocalMidnight(new Date("2026-11-01T06:30:00Z"), "America/Los_Angeles").toISOString(), "2026-11-01T07:00:00.000Z");
    assert.equal(nextLocalMidnight(new Date("2026-11-01T09:30:00Z"), "America/Los_Angeles").toISOString(), "2026-11-02T08:00:00.000Z");
    // Europe/London: the clocks change at 01:00 UTC, midnight is unaffected.
    assert.equal(zonedMidnight("2026-03-29", "Europe/London").toISOString(), "2026-03-29T00:00:00.000Z");
    assert.equal(zonedMidnight("2026-03-30", "Europe/London").toISOString(), "2026-03-29T23:00:00.000Z");
  });

  it("a zone whose DST jump skips midnight starts the day at the jump", () => {
    // America/Santiago moves 00:00 → 01:00 on 2026-09-06: the day starts at 04:00 UTC (01:00 local, UTC−3).
    const start = zonedMidnight("2026-09-06", "America/Santiago");
    assert.equal(start.toISOString(), "2026-09-06T04:00:00.000Z");
    assert.equal(localDay(start, "America/Santiago"), "2026-09-06");
    assert.equal(localDay(new Date(start.getTime() - 1), "America/Santiago"), "2026-09-05");
  });

  it("calendar helpers and an unknown zone (read as UTC)", () => {
    assert.equal(addDays("2026-02-28", 1), "2026-03-01");
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(monthStartOf("2026-11-18"), "2026-11-01");
    assert.equal(nextMonthStartOf("2026-12-18"), "2027-01-01");
    assert.equal(zoneOf("Not/AZone"), "UTC");
    assert.equal(zoneOf(undefined), "UTC");
    assert.equal(localDay(new Date("2026-11-18T23:59:00Z"), zoneOf("Mars/Olympus")), "2026-11-18");
  });
});

describe("member quota", () => {
  it("counts today in the member's zone (Kolkata), not UTC", () => {
    // 2026-11-17T19:00Z is 00:30 on the 18th in Kolkata: yesterday's 30 questions do not block today.
    const r = quota("2026-11-17T19:00:00Z", member("Asia/Kolkata"), [row("2026-11-17", 30)]);
    assert.equal(r.today, "2026-11-18");
    assert.equal(r.quota.state, "ok");
    assert.equal(r.quota.remainingToday, 30);
    assert.equal(r.quota.remainingPeriod, 120);
    assert.equal(r.reached, null);
    assert.equal(r.quota.label, "ENGINE-CHECKED ANSWERS");
    assert.equal(r.quota.resetsAt, "2026-11-18T18:30:00.000Z");
  });

  it("the day cap (LA): reached until the next local midnight, 429 details", () => {
    const r = quota("2026-11-18T07:30:00Z", member("America/Los_Angeles"), [row("2026-11-17", 30)]);
    assert.equal(r.quota.state, "reached");
    assert.equal(r.quota.scope, "day");
    assert.equal(r.quota.label, "FAIR-USE PAUSE");
    assert.equal(r.reached?.resetsAt.toISOString(), "2026-11-18T08:00:00.000Z");
    assert.equal(r.reached?.retryAfterSec, 1800);
    const err = fairUseError(r.reached!);
    assert.equal(err.code, "fair_use_limit");
    assert.equal(err.status, 429);
    assert.equal(err.retryAfterSec, 1800);
    assert.deepEqual(err.details, { resetsAt: "2026-11-18T08:00:00.000Z", scope: "day" });
  });

  it("the month rollover: November's 150 questions block until 1 Dec 00:00 local, then nothing counts", () => {
    const rows = [row("2026-11-03", 30), row("2026-11-10", 30), row("2026-11-17", 30), row("2026-11-24", 30), row("2026-11-29", 30)];
    const before = quota("2026-11-30T18:15:00Z", member("Asia/Kolkata"), rows);
    assert.equal(before.quota.state, "reached");
    assert.equal(before.quota.scope, "month");
    assert.equal(before.quota.resetsAt, "2026-11-30T18:30:00.000Z");
    const after = quota("2026-11-30T18:45:00Z", member("Asia/Kolkata"), rows);
    assert.equal(after.today, "2026-12-01");
    assert.equal(after.quota.state, "ok");
    assert.equal(after.quota.remainingPeriod, 150);
    assert.deepEqual(after.usage, { dayQuestions: 0, periodQuestions: 0, periodCostMicroUsd: 0 });
  });

  it("FIX-3 M4: moving the zone west does not reopen a day the member used up under the old zone", () => {
    // 20:00 UTC on 18 Nov: Kolkata's 19 Nov (used up: 30), Los Angeles' 18 Nov.
    const now = "2026-11-18T20:00:00Z";
    const used = [row("2026-11-19", 30)];
    assert.equal(quota(now, member("Asia/Kolkata"), used).quota.state, "reached");
    const moved = quota(now, member("America/Los_Angeles"), used);
    assert.equal(moved.today, "2026-11-19", "the newest row's day stays in force");
    assert.equal(moved.quota.state, "reached");
    assert.equal(moved.quota.scope, "day");
    assert.equal(moved.reached?.resetsAt.toISOString(), "2026-11-20T08:00:00.000Z", "LA's midnight that ends 19 Nov");
    // An old row is not "the newest day": the local day stands.
    assert.equal(quota(now, member("America/Los_Angeles"), [row("2026-11-17", 30)]).today, "2026-11-18");
  });

  it("low: at or below lowAt left, labelled by the binding scope", () => {
    const today = quota("2026-11-18T12:00:00Z", member("UTC"), [row("2026-11-18", 25)]);
    assert.equal(today.quota.state, "low");
    assert.equal(today.quota.scope, "day");
    assert.equal(today.quota.label, "5 LEFT TODAY");
    const month = quota("2026-11-18T12:00:00Z", member("UTC"), [row("2026-11-02", 30), row("2026-11-05", 30), row("2026-11-09", 30), row("2026-11-12", 30), row("2026-11-18", 27)]);
    assert.equal(month.quota.state, "low");
    assert.equal(month.quota.scope, "month");
    assert.equal(month.quota.remainingToday, 3);
    assert.equal(month.quota.label, "3 LEFT THIS MONTH");
    assert.equal(month.quota.resetsAt, "2026-12-01T00:00:00.000Z");
    const six = quota("2026-11-18T12:00:00Z", member("UTC"), [row("2026-11-18", 24)]);
    assert.equal(six.quota.state, "ok");
  });

  it("the cost cap counts chat and background spend", () => {
    const r = quota("2026-11-18T12:00:00Z", member("UTC"), [row("2026-11-04", 10, 900_000, 100_000), row("2026-11-18", 2, 450_000, 50_000)]);
    assert.equal(r.usage.periodCostMicroUsd, 1_500_000);
    assert.equal(r.quota.state, "reached");
    assert.equal(r.quota.scope, "cost");
    assert.equal(r.reached?.resetsAt.toISOString(), "2026-12-01T00:00:00.000Z");
  });

  it("ended: a non-member reads `ended`, never `reached`, and gets no 429", () => {
    const r = quota("2026-11-18T12:00:00Z", { timeZone: "UTC", member: false, trial: null }, [row("2026-11-18", 30)]);
    assert.equal(r.quota.state, "ended");
    assert.equal(r.quota.label, "MEMBERSHIP ENDED");
    assert.equal(r.reached, null);
  });
});

describe("precedence when several caps are reached", () => {
  const rowsDayAndMonth = [row("2026-11-03", 30), row("2026-11-10", 30), row("2026-11-11", 30), row("2026-11-12", 30), row("2026-11-18", 30)];
  it("day and month → month (the later reset; 'resets at midnight' would be false)", () => {
    const r = quota("2026-11-18T12:00:00Z", member("UTC"), rowsDayAndMonth);
    assert.equal(r.quota.scope, "month");
    assert.equal(r.reached?.scope, "month");
  });
  it("month and cost reset together → month (the plan's order)", () => {
    const r = quota("2026-11-18T12:00:00Z", member("UTC"), [row("2026-11-03", 75, 800_000), row("2026-11-17", 75, 800_000)]);
    assert.equal(r.quota.scope, "month");
  });
  it("day and cost → cost", () => {
    const r = quota("2026-11-18T12:00:00Z", member("UTC"), [row("2026-11-18", 30, 1_600_000)]);
    assert.equal(r.quota.scope, "cost");
  });
  it("trial day and trial total → trial", () => {
    const r = quota("2026-11-18T12:00:00Z", trialist("UTC", "2026-11-14T09:00:00Z", "2026-11-21T09:00:00Z"), [row("2026-11-15", 10), row("2026-11-16", 10), row("2026-11-17", 10), row("2026-11-18", 10)]);
    assert.equal(r.quota.scope, "trial");
    assert.equal(r.quota.resetsAt, "2026-11-21T09:00:00.000Z");
  });
});

describe("trial quota", () => {
  const trial = trialist("UTC", "2026-11-16T10:00:00Z", "2026-11-23T10:00:00Z");
  it("the trial day cap (10) resets at the next local midnight", () => {
    const r = quota("2026-11-18T12:00:00Z", trial, [row("2026-11-18", 10)]);
    assert.equal(r.period, "trial");
    assert.equal(r.quota.period, "trial");
    assert.equal(r.quota.scope, "day");
    assert.equal(r.quota.resetsAt, "2026-11-19T00:00:00.000Z");
  });
  it("the trial total (40) resets at trialEndsAt", () => {
    const r = quota("2026-11-19T12:00:00Z", trial, [row("2026-11-16", 10), row("2026-11-17", 10), row("2026-11-18", 10), row("2026-11-19", 10)]);
    assert.equal(r.quota.scope, "trial");
    assert.equal(r.reached?.resetsAt.toISOString(), "2026-11-23T10:00:00.000Z");
    assert.equal(r.reached?.retryAfterSec, 4 * 86_400 - 2 * 3_600);
  });
  it("the trial cost cap ($0.40) resets at trialEndsAt", () => {
    const r = quota("2026-11-18T12:00:00Z", trial, [row("2026-11-17", 4, 380_000, 20_000)]);
    assert.equal(r.quota.scope, "cost");
    assert.equal(r.quota.resetsAt, "2026-11-23T10:00:00.000Z");
  });
  it("labels: n LEFT IN TRIAL when the trial total binds", () => {
    const r = quota("2026-11-19T12:00:00Z", trial, [row("2026-11-16", 10), row("2026-11-17", 10), row("2026-11-18", 10), row("2026-11-19", 6)]);
    assert.equal(r.quota.state, "low");
    assert.equal(r.quota.remainingToday, 4);
    assert.equal(r.quota.label, "4 LEFT IN TRIAL");
  });
  it("a trial across a month boundary counts October's questions in November", () => {
    const t = trialist("America/Los_Angeles", "2026-10-29T17:00:00Z", "2026-11-05T17:00:00Z");
    const rows = [row("2026-10-29", 10), row("2026-10-30", 10), row("2026-10-31", 10), row("2026-11-01", 9)];
    const r = quota("2026-11-02T18:00:00Z", t, rows);
    assert.equal(r.today, "2026-11-02");
    assert.equal(r.usage.periodQuestions, 39);
    assert.equal(r.quota.remainingPeriod, 1);
    assert.equal(r.quota.remainingToday, 1);
    const full = quota("2026-11-02T18:00:00Z", t, [...rows, row("2026-11-02", 1)]);
    assert.equal(full.quota.scope, "trial");
    assert.equal(full.quota.resetsAt, "2026-11-05T17:00:00.000Z");
    // The same rows as a member: only November counts.
    assert.equal(quota("2026-11-02T18:00:00Z", member("America/Los_Angeles"), rows).usage.periodQuestions, 9);
  });
  it("the trial's first local day comes from trialStartedAt in the member's zone", () => {
    // Started 2026-11-16 20:00 UTC = 01:30 on the 17th in Kolkata: a usage row of the 16th is not part of the trial.
    const t = trialist("Asia/Kolkata", "2026-11-16T20:00:00Z", "2026-11-23T20:00:00Z");
    const r = quota("2026-11-18T06:00:00Z", t, [row("2026-11-16", 30), row("2026-11-17", 5)]);
    assert.equal(r.usage.periodQuestions, 5);
  });
  it("quotaSubjectOf reads the trial only in the trial state", () => {
    const v = viewerFixture({ entitlement: { state: "trial", trial: { active: true, used: true, endsAt: "2026-11-23T10:00:00.000Z" } }, user: { timeZone: "Asia/Kolkata" } });
    const s = quotaSubjectOf(v, new Date("2026-11-16T10:00:00Z"));
    assert.equal(s.timeZone, "Asia/Kolkata");
    assert.deepEqual(s.trial, { startedAt: new Date("2026-11-16T10:00:00Z"), endsAt: new Date("2026-11-23T10:00:00.000Z") });
    assert.equal(quotaSubjectOf(viewerFixture(), null).trial, null);
  });
});

describe("env overrides through limits.server.ts", () => {
  it("COACH_LIMIT_MEMBER_DAY / _TRIAL_TOTAL / _MEMBER_COST_MICRO_USD change the caps the quota applies", () => {
    const limits = effectiveLimits({ COACH_LIMIT_MEMBER_DAY: "3", COACH_LIMIT_TRIAL_TOTAL: "5", COACH_LIMIT_MEMBER_COST_MICRO_USD: "1000" });
    assert.equal(quota("2026-11-18T12:00:00Z", member("UTC"), [row("2026-11-18", 3)], limits).quota.scope, "day");
    assert.equal(quota("2026-11-18T12:00:00Z", member("UTC"), [row("2026-11-18", 1, 1000)], limits).quota.scope, "cost");
    const t = trialist("UTC", "2026-11-16T10:00:00Z", "2026-11-23T10:00:00Z");
    assert.equal(quota("2026-11-18T12:00:00Z", t, [row("2026-11-17", 5)], limits).quota.scope, "trial");
    assert.equal(quota("2026-11-18T12:00:00Z", member("UTC"), [row("2026-11-18", 2)]).quota.state, "ok", "defaults untouched");
    assert.equal(L.member.perMonth, COACH_LIMITS.member.perMonth);
  });
});

describe("usage rows and the charge statements", () => {
  it("usageRowsOf keeps the trial start from the LEFT JOIN row and drops the empty one", () => {
    const at = new Date("2026-11-16T10:00:00Z");
    assert.deepEqual(usageRowsOf([{ trialStartedAt: at, day: null, questions: null, chatCostMicroUsd: null, bgCostMicroUsd: null }]), { trialStartedAt: at, rows: [] });
    const r = usageRowsOf([{ trialStartedAt: null, day: "2026-11-18", questions: 2, chatCostMicroUsd: 10n, bgCostMicroUsd: 0 }]);
    assert.deepEqual(r.rows, [row("2026-11-18", 2, 10, 0)]);
  });

  it("chatChargeSql: the usage upsert (question only when counted) and the spend upsert on the UTC day", () => {
    const tokens = { inputTokens: 5100, outputTokens: 300, cacheReadTokens: 4000, cacheWriteTokens: 0 };
    const [usage, spend] = chatChargeSql({ userId: 7n, day: "2026-11-19", now: new Date("2026-11-18T20:00:00Z"), counted: false, tokens, costMicroUsd: 4321.4 });
    assert.match(usage!.text, /ON CONFLICT \("userId", day\) DO UPDATE SET/);
    assert.deepEqual(usage!.values, [7n, "2026-11-19", 0, 5100, 300, 4000, 0, 4321]);
    assert.match(spend!.text, /INSERT INTO coach_spend_days/);
    assert.deepEqual(spend!.values, ["2026-11-18", 4321]);
    const counted = chatChargeSql({ userId: 7n, day: "2026-11-19", now: new Date(), counted: true, tokens, costMicroUsd: 1 });
    assert.equal(counted[0]!.values[2], 1);
  });

  it("bgChargeSql adds to bgCostMicroUsd only", () => {
    const [usage, spend] = bgChargeSql({ userId: 7n, day: "2026-11-18", now: new Date("2026-11-18T20:00:00Z"), costMicroUsd: 120 });
    assert.match(usage!.text, /"bgCostMicroUsd" = coach_usage_days\."bgCostMicroUsd" \+ EXCLUDED\."bgCostMicroUsd"/);
    assert.doesNotMatch(usage!.text, /questions/);
    assert.deepEqual(spend!.values, ["2026-11-18", 120]);
  });
});
