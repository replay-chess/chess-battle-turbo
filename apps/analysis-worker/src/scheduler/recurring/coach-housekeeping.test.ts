// The coach housekeeping slice, pure parts (phase-07 plan §7.8 HOUSEKEEPING, D6): the budget formula with the floor
// and the optional ceiling, the statements' bounds (180 days in batches of 5,000, 400 days, 90 s, tomorrow's UTC day,
// the entitled predicate of packages/db), the env settings. Postgres: coach-housekeeping.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { EnvError, parseCoachSettings } from "../../config/env";
import {
  budgetFor,
  COACH_COUNTERS_KEEP_DAYS,
  COACH_MESSAGE_KEEP_DAYS,
  COACH_RETENTION_BATCH,
  COACH_STREAMING_STALE_SEC,
  coachHousekeeping,
  emptyThreadsStatement,
  pruneCountersStatements,
  retentionStatement,
  staleStreamingStatement,
  tomorrowBudgetStatement,
} from "./coach-housekeeping";

const budget = { floorMicroUsd: 5_000_000, perMemberMicroUsd: 80_000, maxMicroUsd: 50_000_000 };

describe("coach housekeeping slice", () => {
  it("budget = LEAST(max, GREATEST(floor, perMember × entitled))", () => {
    assert.equal(budgetFor(0, budget), 5_000_000, "the floor");
    assert.equal(budgetFor(62, budget), 5_000_000, "62 × $0.08 = $4.96 < floor");
    assert.equal(budgetFor(100, budget), 8_000_000);
    assert.equal(budgetFor(10_000, budget), 50_000_000, "the ceiling");
    assert.equal(budgetFor(10_000, { ...budget, maxMicroUsd: null }), 800_000_000, "no ceiling");
  });

  it("statements: the retention batch, the counters, the stale sweep, tomorrow's budget on the entitled count", () => {
    assert.deepEqual(retentionStatement().values, [COACH_MESSAGE_KEEP_DAYS, COACH_RETENTION_BATCH]);
    assert.equal(COACH_MESSAGE_KEEP_DAYS, 180);
    assert.equal(COACH_RETENTION_BATCH, 5_000);
    assert.deepEqual(pruneCountersStatements().map((s) => s.values), [[COACH_COUNTERS_KEEP_DAYS], [COACH_COUNTERS_KEEP_DAYS], [COACH_COUNTERS_KEEP_DAYS]]);
    assert.match(pruneCountersStatements()[2]!.text, /DELETE FROM coach_review_text_days WHERE day </);
    // FIX-3 M8: threads the retention emptied (no message left, last one older than the message retention)
    const t = emptyThreadsStatement();
    assert.match(t.text, /DELETE FROM coach_threads/);
    assert.match(t.text, /NOT EXISTS \(SELECT 1 FROM coach_messages m WHERE m\."threadId" = t\.id\)/);
    assert.deepEqual(t.values, [COACH_MESSAGE_KEEP_DAYS, COACH_RETENTION_BATCH]);
    assert.equal(COACH_COUNTERS_KEEP_DAYS, 400);
    assert.match(staleStreamingStatement().text, /SET status = 'FAILED'\s+WHERE status = 'STREAMING'/);
    assert.deepEqual(staleStreamingStatement().values, [COACH_STREAMING_STALE_SEC]);
    const b = tomorrowBudgetStatement(budget);
    assert.ok(b.text.includes(entitledSqlText("u")));
    assert.match(b.text, /\(\(now\(\) AT TIME ZONE 'UTC'\)\)::date \+ 1/);
    assert.match(b.text, /ON CONFLICT \(day\) DO UPDATE SET "budgetMicroUsd" = EXCLUDED\."budgetMicroUsd"/);
    assert.deepEqual(b.values, [5_000_000, 80_000, 50_000_000]);
    const slice = coachHousekeeping(() => budget);
    assert.equal(slice.id, "coach-housekeeping");
    assert.equal(slice.statements!({} as never).length, 7);
    assert.equal(slice.run, undefined, "everything rides in HOUSEKEEPING's one batch (+ backlog batches in after())");
  });

  it("env: defaults $5 / $0.08 / no ceiling; amounts in µUSD; a ceiling under the floor is refused", () => {
    const d = parseCoachSettings({}, "test");
    assert.deepEqual(d.budget, { floorMicroUsd: 5_000_000, perMemberMicroUsd: 80_000, maxMicroUsd: null });
    assert.equal(d.reviewLlmText, false, "REVIEW_LLM_TEXT defaults off");
    assert.equal(d.llm, null);
    const s = parseCoachSettings({ COACH_DAILY_BUDGET_FLOOR_USD: "2.5", COACH_BUDGET_PER_MEMBER_USD: "0.1", COACH_DAILY_BUDGET_MAX_USD: "40" }, "test");
    assert.deepEqual(s.budget, { floorMicroUsd: 2_500_000, perMemberMicroUsd: 100_000, maxMicroUsd: 40_000_000 });
    assert.throws(() => parseCoachSettings({ COACH_DAILY_BUDGET_MAX_USD: "1" }, "test"), EnvError);
    assert.throws(() => parseCoachSettings({ COACH_DAILY_BUDGET_FLOOR_USD: "-1" }, "test"), EnvError);
    // FIX-3: the review-text budget (its own, not the chat cap) with its env overrides; a bad value refuses to boot.
    assert.deepEqual(d.reviewTextLimits, { perDay: 15, perMonth: 150, costMicroUsdPerMonth: 1_000_000 });
    const r = parseCoachSettings(
      { COACH_LIMIT_REVIEW_TEXT_DAY: "5", COACH_LIMIT_REVIEW_TEXT_MONTH: "60", COACH_LIMIT_REVIEW_TEXT_COST_MICRO_USD: "250000" },
      "test",
    );
    assert.deepEqual(r.reviewTextLimits, { perDay: 5, perMonth: 60, costMicroUsdPerMonth: 250_000 });
    assert.throws(() => parseCoachSettings({ COACH_LIMIT_REVIEW_TEXT_DAY: "0" }, "test"), EnvError);
    assert.throws(() => parseCoachSettings({ COACH_LIMIT_REVIEW_TEXT_MONTH: "lots" }, "test"), EnvError);
  });

  it("env: REVIEW_LLM_TEXT on parses the LLM config (mock refused in production, key and model required for openrouter)", () => {
    assert.equal(parseCoachSettings({ REVIEW_LLM_TEXT: "on" }, "test").llm?.provider, "mock");
    assert.throws(() => parseCoachSettings({ REVIEW_LLM_TEXT: "on", COACH_LLM_PROVIDER: "mock" }, "production"), EnvError);
    assert.throws(() => parseCoachSettings({ REVIEW_LLM_TEXT: "on", COACH_LLM_PROVIDER: "openrouter" }, "dev"), /OPENROUTER_API_KEY/);
    const or = parseCoachSettings(
      { REVIEW_LLM_TEXT: "on", COACH_LLM_PROVIDER: "openrouter", OPENROUTER_API_KEY: "k", COACH_TEXT_MODEL: "vendor/some-model" },
      "production",
    );
    assert.equal(or.llm?.provider, "openrouter");
    assert.equal(parseCoachSettings({ REVIEW_LLM_TEXT: "off", COACH_LLM_PROVIDER: "mock" }, "production").llm, null, "off: no LLM config needed");
  });

  it("env: the interactive engine budget and idle time", () => {
    const d = parseCoachSettings({}, "test").interactive;
    assert.deepEqual(d, { nodesDefault: 250_000, nodesMax: 400_000, idleMs: 600_000 });
    assert.deepEqual(parseCoachSettings({ ENGINE_INTERACTIVE_NODES_MAX: "300000", ENGINE_INTERACTIVE_IDLE_MS: "60000" }, "test").interactive, {
      nodesDefault: 250_000,
      nodesMax: 300_000,
      idleMs: 60_000,
    });
    assert.throws(() => parseCoachSettings({ ENGINE_INTERACTIVE_NODES_DEFAULT: "300000", ENGINE_INTERACTIVE_NODES_MAX: "200000" }, "test"), EnvError);
    assert.throws(() => parseCoachSettings({ ENGINE_INTERACTIVE_NODES_MAX: "900000" }, "test"), EnvError);
  });
});
