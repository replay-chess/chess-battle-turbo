// The P10 timer audit (phase-10 plan §9.6, §12.1 `timer-audit.test`, D9; api-perf §5): the worker with every P10 kind
// registered keeps no timer of its own. A fake clock and a round-trip counter over 24 idle hours with no due row → no
// database round trip after boot until the 24-h cap; three planned NOTIFY_REMINDERS rows → exactly three wakes, each at
// its runAt (the worker sleeps until min(runAt)); a kick carrying a later runAt (the web's settings change) only moves
// the sleep, without a query.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JOB_PRIORITY, P10_JOB_KINDS, type RunJobKind } from "@repo/contracts/internal/jobs";
import { CountingDb, type Statement } from "../db/client";
import { runJob, type HandlerMap } from "../jobs/runner";
import type { JobHandler } from "../jobs/types";
import { silentLogger } from "../obs/log";
import { Metrics } from "../obs/metrics";
import { noopTelemetry } from "../obs/telemetry";
import { doneStatement, lockGuardStatement } from "../queue/outcome";
import { FakeClock } from "../scheduler/clock";
import { MAX_SLEEP_MS, Scheduler } from "../scheduler/scheduler";
import { RecordingEmitter } from "../socket/emit";
import { FakeQueue } from "../testing/fake-queue";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 2, 9, 0, 0);
const ME = "test-worker-00000001";

function setup() {
  const clock = new FakeClock(T0);
  const queue = new FakeQueue(() => clock.now());
  const db = new CountingDb(queue);
  const metrics = new Metrics({ workerId: ME, bootId: "00000001", version: "0", profile: "sf18-v1" }, T0);
  const emitter = new RecordingEmitter();
  const wakes: { kind: string; at: number }[] = [];
  // Each P10 kind's handler records its wake and ends DONE in one guarded batch (the audit is about when the worker
  // wakes and how many round trips it costs, not about the handlers' own statements, which their tests cover).
  const handlers: HandlerMap = {};
  for (const kind of P10_JOB_KINDS) {
    const h: JobHandler<RunJobKind> = {
      kind,
      async run(ctx) {
        wakes.push({ kind, at: clock.now() });
        await ctx.db.batch([lockGuardStatement(ctx.job.id, ME), doneStatement(ctx.job.id, ME)]);
        return "done";
      },
    };
    (handlers as Record<string, JobHandler<RunJobKind>>)[kind] = h;
  }
  const scheduler: Scheduler = new Scheduler({
    db,
    clock,
    log: silentLogger,
    metrics,
    emitter,
    appEnv: "test",
    me: ME,
    workerId: "test-worker",
    kinds: [...P10_JOB_KINDS],
    payloadVMax: 1,
    envFault: null,
    bootPlan: (): Statement[] => [],
    runJob: (job, stopSignal) =>
      runJob(job, {
        db,
        clock,
        log: silentLogger,
        metrics,
        telemetry: noopTelemetry,
        emitter,
        me: ME,
        appEnv: "test",
        handlers,
        engine: null,
        evalCache: null,
        evalCacheMaxBytes: 0,
        lag: null,
        stopSignal,
        isWatched: () => false,
        takeFault: () => null,
      }),
  });
  return { clock, queue, db, scheduler, wakes };
}

const reminder = (queue: FakeQueue, at: number, minute: number) =>
  queue.add({
    kind: "NOTIFY_REMINDERS",
    runAtMs: at,
    priority: JOB_PRIORITY.NOTIFY,
    dedupeKey: `rem:2026-12-02:${minute}`,
    payload: { v: 1, day: "2026-12-02", minute },
  });

describe("P10 timer audit", () => {
  it("24 idle hours with the P10 kinds registered and nothing due: no round trip until the 24-h cap", async () => {
    const s = setup();
    await s.scheduler.start();
    await s.clock.advance(0);
    const before = s.db.counters.roundTrips;
    await s.clock.advance(24 * HOUR - 1);
    assert.equal(s.db.counters.roundTrips - before, 0, "silent for 24 h");
    assert.equal(s.clock.pending, 1, "one timer: the sleep, at the cap");
    assert.equal(s.clock.nextDue, T0 + MAX_SLEEP_MS);
    assert.deepEqual(s.wakes, []);
  });

  it("three planned reminder rows → exactly three wakes, each at its runAt, and silence in between", async () => {
    const s = setup();
    const at = [T0 + 1 * HOUR, T0 + 5 * HOUR + 30 * 60_000, T0 + 9 * HOUR];
    at.forEach((t, i) => reminder(s.queue, t, 600 + i));
    await s.scheduler.start();
    await s.clock.advance(0);
    const afterBoot = s.db.counters.roundTrips;
    await s.clock.advance(1 * HOUR - 1);
    assert.equal(s.db.counters.roundTrips, afterBoot, "nothing before the first runAt");
    await s.clock.advance(24 * HOUR - (1 * HOUR - 1) - 1);
    assert.deepEqual(
      s.wakes.map((w) => [w.kind, w.at]),
      at.map((t) => ["NOTIFY_REMINDERS", t]),
    );
    // Per wake: claim · the handler's batch · claim · drain-end batch (≤ 4 round trips), nothing else.
    assert.ok(s.db.counters.roundTrips - afterBoot <= 3 * 4, `${s.db.counters.roundTrips - afterBoot} round trips for 3 wakes`);
  });

  it("a kick with a later runAt (a settings change planned from the web) moves the sleep without a query", async () => {
    const s = setup();
    await s.scheduler.start();
    await s.clock.advance(0);
    const before = s.db.counters.roundTrips;
    const runAt = T0 + 3 * HOUR;
    reminder(s.queue, runAt, 700);
    s.scheduler.kick({ v: 1, reason: "notify", kinds: ["NOTIFY_REMINDERS"], runAt: new Date(runAt).toISOString() });
    await s.clock.advance(0);
    assert.equal(s.db.counters.roundTrips, before, "the kick itself costs no query");
    assert.equal(s.clock.nextDue, runAt);
    await s.clock.advance(3 * HOUR);
    assert.deepEqual(s.wakes.map((w) => w.at), [runAt]);
  });
});
