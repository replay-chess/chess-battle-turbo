// The `backup` recurring slice (phase-13 plan §7.4, §7.6, §12.1 `backup.test.ts`): one 21:00 UTC row inside the 26-h
// window with `backup:<day>`, none with BACKUP_ENABLED off; registered in RECURRING_SLICES before the HOUSEKEEPING
// planner; and P3's timer audit with the slice ON: 24 simulated hours after boot cost database round trips only at the
// one daily 21:00 wake, where HOUSEKEEPING (engine lane) and BACKUP (I/O lane) run together (api-perf §5, AP-08).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { CountingDb, type Driver, type Row, type Statement } from "../../db/client";
import { housekeepingHandler } from "../../jobs/housekeeping";
import { runJob, type HandlerMap } from "../../jobs/runner";
import type { JobHandler } from "../../jobs/types";
import { silentLogger } from "../../obs/log";
import { Metrics } from "../../obs/metrics";
import { noopTelemetry } from "../../obs/telemetry";
import { IoLane } from "../../queue/lanes";
import { doneStatement, lockGuardStatement } from "../../queue/outcome";
import { RecordingEmitter } from "../../socket/emit";
import { FakeQueue } from "../../testing/fake-queue";
import { defaultWeaknessSettings } from "../../weakness/settings";
import { FakeClock } from "../clock";
import { collectPlan, planWindow } from "../daily-plan";
import { Scheduler } from "../scheduler";
import { backupSlice } from "./backup";
import { RECURRING_SLICES } from "./index";

const HOUR = 3_600_000;

describe("backup slice plan()", () => {
  it("exactly one row at 21:00 UTC inside a 26 h window, dedupe backup:<day>", () => {
    const rows = backupSlice(() => true).plan!(planWindow(Date.UTC(2026, 11, 16, 10, 0)));
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], {
      kind: "BACKUP",
      priority: JOB_PRIORITY.HOUSEKEEPING,
      payload: { v: 1, day: "2026-12-16" },
      dedupeKey: "backup:2026-12-16",
      runAt: new Date("2026-12-16T21:00:00.000Z"),
      maxAttempts: JOB_MAX_ATTEMPTS.BACKUP,
    });
    // planned after today's run: the next row is tomorrow's
    const late = backupSlice(() => true).plan!(planWindow(Date.UTC(2026, 11, 16, 21, 30)));
    assert.deepEqual(late.map((r) => r.dedupeKey), ["backup:2026-12-17"]);
    // a window that starts exactly at 21:00 holds today's run and, 24 h later, tomorrow's (dedupe keeps each once)
    assert.deepEqual(backupSlice(() => true).plan!(planWindow(Date.UTC(2026, 11, 16, 21))).map((r) => r.dedupeKey), [
      "backup:2026-12-16",
      "backup:2026-12-17",
    ]);
  });

  it("none with BACKUP_ENABLED off", () => {
    assert.deepEqual(backupSlice(() => false).plan!(planWindow(Date.UTC(2026, 11, 16, 10, 0))), []);
  });

  it("is registered before the HOUSEKEEPING planner and plans nothing with the env switch unset", () => {
    const ids = RECURRING_SLICES.map((s) => s.id);
    assert.ok(ids.includes("backup"));
    assert.equal(ids.indexOf("backup"), ids.indexOf("housekeeping-plan") - 1);
    const saved = process.env.BACKUP_ENABLED;
    delete process.env.BACKUP_ENABLED;
    try {
      const plan = collectPlan(RECURRING_SLICES, planWindow(Date.UTC(2026, 11, 16, 10, 0)));
      assert.deepEqual(plan.rows.filter((r) => r.kind === "BACKUP"), []);
    } finally {
      if (saved !== undefined) process.env.BACKUP_ENABLED = saved;
    }
  });
});

/** Records the fake clock's time of every round trip. */
class TimedDriver implements Driver {
  readonly at: number[] = [];
  constructor(
    private readonly inner: FakeQueue,
    private readonly now: () => number,
  ) {}
  run(ss: readonly Statement[], transaction: boolean): Promise<Row[][]> {
    this.at.push(this.now());
    return this.inner.run(ss, transaction);
  }
  close(): Promise<void> {
    return this.inner.close();
  }
}

describe("timer audit with the backup slice on (P3 api-perf §5)", () => {
  it("24 simulated hours: every round trip after boot is at the one 21:00 wake; HOUSEKEEPING and BACKUP both run there", async () => {
    const T0 = Date.UTC(2026, 11, 16, 10, 0, 0);
    const ME = "test-worker-00000001";
    const clock = new FakeClock(T0);
    const queue = new FakeQueue(() => clock.now());
    const driver = new TimedDriver(queue, () => clock.now());
    const db = new CountingDb(driver);
    const metrics = new Metrics({ workerId: ME, bootId: "00000001", version: "0", profile: "sf18-v1" }, T0);
    const emitter = new RecordingEmitter();
    const slices = RECURRING_SLICES.map((s) => (s.id === "backup" ? backupSlice(() => true) : s));
    const wakes: { kind: string; at: number }[] = [];
    // The audit is about when the worker wakes and what that costs, not about the backup's own statements (its int
    // test covers them): BACKUP records its wake and ends DONE in one guarded batch.
    const backupStub: JobHandler<"BACKUP"> = {
      kind: "BACKUP",
      async run(ctx) {
        wakes.push({ kind: "BACKUP", at: clock.now() });
        await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), doneStatement(ctx.job.id, ctx.me)]);
        return "done";
      },
    };
    const hk = housekeepingHandler(slices, undefined, { weakness: defaultWeaknessSettings() });
    const handlers: HandlerMap = {
      HOUSEKEEPING: {
        kind: "HOUSEKEEPING",
        async run(ctx) {
          wakes.push({ kind: "HOUSEKEEPING", at: clock.now() });
          return hk.run(ctx);
        },
      },
      BACKUP: backupStub,
    };
    const deps = (me: string, stopSignal: AbortSignal) => ({
      db,
      clock,
      log: silentLogger,
      metrics,
      telemetry: noopTelemetry,
      emitter,
      me,
      appEnv: "test" as const,
      handlers,
      engine: null,
      evalCache: null,
      evalCacheMaxBytes: 0,
      lag: null,
      stopSignal,
      isWatched: () => false,
      takeFault: () => null,
    });
    const lane = new IoLane({
      db,
      clock,
      log: silentLogger,
      metrics,
      emitter,
      me: ME,
      workerId: "test-worker",
      kinds: ["BACKUP"],
      payloadVMax: 1,
      runJob: async (job, slotMe, stopSignal) => {
        await runJob(job, deps(slotMe, stopSignal));
      },
    });
    const scheduler: Scheduler = new Scheduler({
      db,
      clock,
      log: silentLogger,
      metrics,
      emitter,
      appEnv: "test",
      me: ME,
      workerId: "test-worker",
      kinds: ["HOUSEKEEPING"],
      payloadVMax: 1,
      envFault: null,
      bootPlan: (): Statement[] => collectPlan(slices, planWindow(clock.now())).statements,
      siblingIds: lane.bootIds.filter((id) => id !== ME),
      runJob: (job, stopSignal) => runJob(job, deps(ME, stopSignal)),
    });

    await scheduler.start();
    lane.start();
    await clock.advance(0);
    const backups = () => queue.byKind("BACKUP").map((j) => [j.dedupeKey, new Date(j.runAtMs).toISOString(), j.status]);
    assert.deepEqual(backups(), [["backup:2026-12-16", "2026-12-16T21:00:00.000Z", "QUEUED"]], "the boot's DAILY_PLAN planned tonight's backup");
    const bootTrips = driver.at.length;

    await clock.advance(24 * HOUR);
    const after = driver.at.slice(bootTrips);
    const nine = Date.UTC(2026, 11, 16, 21);
    assert.ok(after.length > 0);
    assert.deepEqual([...new Set(after)], [nine], "every round trip of the day is at the one 21:00 wake");
    assert.deepEqual(wakes.map((w) => [w.kind, w.at]).sort(), [["BACKUP", nine], ["HOUSEKEEPING", nine]]);
    assert.deepEqual(backups(), [
      ["backup:2026-12-16", "2026-12-16T21:00:00.000Z", "DONE"],
      ["backup:2026-12-17", "2026-12-17T21:00:00.000Z", "QUEUED"],
    ], "HOUSEKEEPING's DAILY_PLAN planned tomorrow's backup, once");
    const tomorrow = Date.UTC(2026, 11, 17, 21);
    assert.equal(scheduler.view().nextRunAtMs, tomorrow);
    assert.equal(clock.nextDue, tomorrow, "both lanes sleep until the next 21:00");
    await lane.stop(1_000);
    await scheduler.stop(1_000);
  });
});
