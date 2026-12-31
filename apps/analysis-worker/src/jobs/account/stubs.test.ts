// P10 wave-1 wiring (phase-10 plan §7.8, §13 WP0 task 0.5): the `deps.account` group registers the nine account and
// notification kinds (all I/O lane), the planner slices are in HOUSEKEEPING's order with p10-dst before p10-reminders,
// and the analysis hook plans nothing for a game without members. (The wave-1 stub handlers are gone: FIX-1.)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { P10_JOB_KINDS } from "@repo/contracts/internal/jobs";
import { loadEnv } from "../../config/env";
import { IO_KINDS, kickTargets } from "../../queue/lanes";
import { RECURRING_SLICES } from "../../scheduler/recurring";
import { defaultHandlers, type HandlerDeps } from "..";
import { afterAnalysis } from "./after-analysis";

const settings = loadEnv({
  APP_ENV: "test",
  WORKER_DATABASE_URL: "postgresql://replay_worker:pw@localhost:5432/replay",
  INTERNAL_API_SECRET: `wk:${Buffer.alloc(32, 1).toString("base64")},webwk:${Buffer.alloc(32, 2).toString("base64")}`,
  ENGINE: "fake",
}).account;

describe("P10 job registry (deps.account)", () => {
  it("registers the nine P10 kinds only with the account deps", () => {
    const base = {} as unknown as HandlerDeps;
    const without = defaultHandlers(base);
    for (const kind of P10_JOB_KINDS) assert.equal(without[kind], undefined, kind);
    const withAccount = defaultHandlers({ ...base, account: { settings } } as HandlerDeps);
    for (const kind of P10_JOB_KINDS) assert.equal(withAccount[kind]?.kind, kind, kind);
  });

  it("every P10 kind runs on the I/O lane: a kick naming one wakes the I/O lane only", () => {
    for (const kind of P10_JOB_KINDS) assert.ok(IO_KINDS.includes(kind), kind);
    assert.deepEqual(kickTargets({ kinds: ["NOTIFY_DISPATCH"] }), { engine: false, io: true });
    assert.deepEqual(kickTargets({ kinds: ["ACCOUNT_PURGE", "ANALYZE_GAME"] }), { engine: true, io: true });
  });

  it("the analysis hook (P10-WP3A) plans nothing for a game without members", () => {
    assert.deepEqual(afterAnalysis({ members: [], gameId: "1", gameRef: "cref", reason: "live_end", waitedMs: 0, nowMs: Date.now() }), []);
  });
});

describe("P10 planner slices", () => {
  const ids = RECURRING_SLICES.map((s) => s.id);
  it("are registered before the planner, DST before reminders", () => {
    for (const id of ["p10-housekeeping", "p10-dst", "p10-reminders", "p10-weekly", "p10-milestones"]) {
      assert.ok(ids.includes(id), id);
      assert.ok(ids.indexOf(id) < ids.indexOf("housekeeping-plan"), `${id} before the planner`);
    }
    assert.ok(ids.indexOf("p10-dst") < ids.indexOf("p10-reminders"));
    assert.equal(new Set(ids).size, ids.length);
  });

  it("plan no rows in any window while they are stubs (P10-WP3A built dst, reminders, weekly and milestones; P10-WP5 housekeeping)", () => {
    const from = new Date("2026-12-05T21:00:00Z");
    const to = new Date(from.getTime() + 26 * 3_600_000);
    const built = new Set(["p10-dst", "p10-reminders", "p10-weekly", "p10-milestones", "p10-housekeeping"]);
    for (const slice of RECURRING_SLICES.filter((s) => s.id.startsWith("p10-") && !built.has(s.id))) {
      assert.deepEqual(slice.plan?.({ from, to }), [], slice.id);
      assert.equal(slice.statements, undefined, slice.id);
      assert.equal(slice.run, undefined, slice.id);
    }
  });
});
