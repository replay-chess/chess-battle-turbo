// fix-r27 (audit item 6): the runner's generic job signals. Every kind runs inside a `job.<KIND>` transaction and
// samples `worker.job.duration_ms{kind,outcome}`; a failure counts `worker.job.fail{kind,code}`. A handler that
// already sends one of them (`selfReports`) keeps its own and the runner sends no second one.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { CountingDb } from "../db/client";
import { silentLogger } from "../obs/log";
import { Metrics } from "../obs/metrics";
import { RecordingTelemetry } from "../obs/telemetry";
import { claimJob } from "../queue/claim";
import { doneStatement, lockGuardStatement } from "../queue/outcome";
import { FakeClock } from "../scheduler/clock";
import { RecordingEmitter } from "../socket/emit";
import { FakeQueue } from "../testing/fake-queue";
import { runJob, type HandlerMap } from "./runner";
import { JobError, type JobHandler, type SelfReportedSignal } from "./types";

const REF = "cgamereference0000000001";
const ME = "test-worker-00000001";

function setup(
  run: JobHandler<"ANALYZE_GAME">["run"],
  opts: { selfReports?: readonly SelfReportedSignal[]; payload?: Record<string, unknown>; telemetry?: RecordingTelemetry } = {},
) {
  const clock = new FakeClock();
  const queue = new FakeQueue(() => clock.now());
  const db = new CountingDb(queue);
  const metrics = new Metrics({ workerId: ME, bootId: "00000001", version: "0", profile: "sf18-v1" }, clock.now());
  const telemetry = opts.telemetry ?? new RecordingTelemetry();
  const job = queue.add({ kind: "ANALYZE_GAME", priority: JOB_PRIORITY.GAME_ENDED, payload: opts.payload ?? { v: 1, gameId: "1", gameRef: REF, reason: "live_end" } });
  const stop = new AbortController();
  const handlers: HandlerMap = { ANALYZE_GAME: { kind: "ANALYZE_GAME", run, ...(opts.selfReports ? { selfReports: opts.selfReports } : {}) } };
  const go = async () => {
    const claimed = await claimJob(db, ME, ["ANALYZE_GAME"], 1);
    if (!claimed) throw new Error("nothing claimed");
    return runJob(claimed, {
      db,
      clock,
      log: silentLogger,
      metrics,
      telemetry,
      emitter: new RecordingEmitter(),
      me: ME,
      appEnv: "test",
      handlers,
      engine: null,
      evalCache: null,
      evalCacheMaxBytes: 0,
      lag: null,
      stopSignal: stop.signal,
      isWatched: () => false,
      takeFault: () => null,
    });
  };
  return { clock, job, telemetry, stop, go };
}

const done: JobHandler<"ANALYZE_GAME">["run"] = async (ctx) => {
  await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), doneStatement(ctx.job.id, ctx.me)]);
  return "done";
};

describe("runner: generic job signals", () => {
  it("a finished job: one job.<KIND> transaction and one duration sample {kind, outcome: done}", async () => {
    const s = setup(done);
    assert.equal(await s.go(), "done");
    assert.deepEqual(s.telemetry.spans, [{ name: "job.ANALYZE_GAME", attributes: { kind: "ANALYZE_GAME" }, parent: null, transaction: true }]);
    const durations = s.telemetry.named("worker.job.duration_ms");
    assert.equal(durations.length, 1);
    assert.equal(durations[0]!.kind, "distribution");
    assert.deepEqual(durations[0]!.attributes, { kind: "ANALYZE_GAME", outcome: "done" });
    assert.ok(durations[0]!.value >= 0);
    assert.equal(s.telemetry.named("worker.job.fail").length, 0);
  });

  it("a thrown JobError: fail{kind, code} once and duration {outcome: failed}", async () => {
    const s = setup(async () => {
      throw new JobError("timeout", "too slow");
    });
    assert.equal(await s.go(), "failed");
    assert.deepEqual(s.telemetry.named("worker.job.fail").map((m) => m.attributes), [{ kind: "ANALYZE_GAME", code: "timeout" }]);
    assert.deepEqual(s.telemetry.named("worker.job.duration_ms").map((m) => m.attributes), [{ kind: "ANALYZE_GAME", outcome: "failed" }]);
  });

  it("a handler that wrote its own failure and returned failed: fail{code: handler}", async () => {
    const s = setup(async () => "failed");
    assert.equal(await s.go(), "failed");
    assert.deepEqual(s.telemetry.named("worker.job.fail").map((m) => m.attributes), [{ kind: "ANALYZE_GAME", code: "handler" }]);
    assert.deepEqual(s.telemetry.named("worker.job.duration_ms").map((m) => m.attributes), [{ kind: "ANALYZE_GAME", outcome: "failed" }]);
  });

  it("an invalid payload: fail{code: internal} and duration {outcome: failed}, no transaction", async () => {
    const s = setup(done, { payload: { v: 1, gameId: 7 } });
    assert.equal(await s.go(), "failed");
    assert.deepEqual(s.telemetry.named("worker.job.fail").map((m) => m.attributes), [{ kind: "ANALYZE_GAME", code: "internal" }]);
    assert.deepEqual(s.telemetry.named("worker.job.duration_ms").map((m) => m.attributes), [{ kind: "ANALYZE_GAME", outcome: "failed" }]);
    assert.equal(s.telemetry.spans.length, 0);
  });

  it("selfReports: no second transaction, failure count or finished-run duration", async () => {
    const ok = setup(done, { selfReports: ["span", "fail", "duration"] });
    assert.equal(await ok.go(), "done");
    assert.equal(ok.telemetry.spans.length, 0);
    assert.equal(ok.telemetry.named("worker.job.duration_ms").length, 0);

    const bad = setup(
      async () => {
        throw new Error("boom");
      },
      { selfReports: ["span", "fail", "duration"] },
    );
    assert.equal(await bad.go(), "failed");
    assert.equal(bad.telemetry.named("worker.job.fail").length, 0, "the handler's onFailed counts it");
    // The handler samples only a finished run, so the runner still samples the failed one.
    assert.deepEqual(bad.telemetry.named("worker.job.duration_ms").map((m) => m.attributes), [{ kind: "ANALYZE_GAME", outcome: "failed" }]);
  });

  it("a throwing metric sink never fails the job", async () => {
    class Broken extends RecordingTelemetry {
      override metric(): void {
        throw new Error("sentry down");
      }
    }
    const s = setup(done, { telemetry: new Broken() });
    assert.equal(await s.go(), "done");
    assert.equal(s.job.status, "DONE");
  });
});
