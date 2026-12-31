// fix-r27 (audit item 5): the worker logger forwards warn and error entries, and the job lifecycle summaries, to the
// forwarder (Sentry Logs); everything else stays on stdout/stderr only. Like apps/web-socket/test/logger-forward.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLogger, forwardsInfo, logAttributesOf, type LogFields } from "./log";

function capture(level: "debug" | "info" | "warn" | "error" = "debug") {
  const lines: string[] = [];
  const seen: Array<[string, string, LogFields]> = [];
  const log = createLogger(level, { svc: "analysis-worker", worker: "w1" }, (line) => void lines.push(line), (lvl, msg, fields) => void seen.push([lvl, msg, fields]));
  return { log, lines, seen };
}

describe("worker logger → forwarder", () => {
  it("warn and error are forwarded with the base fields; debug and ordinary info are not", () => {
    const { log, lines, seen } = capture();
    log.debug("d", { a: 1 });
    log.info("pass 1 started", { jobId: "j1" });
    log.warn("w", { jobId: "j1" });
    log.error("e", { code: "timeout" });
    assert.equal(lines.length, 4, "stdout/stderr keep every entry");
    assert.deepEqual(seen, [
      ["warn", "w", { svc: "analysis-worker", worker: "w1", jobId: "j1" }],
      ["error", "e", { svc: "analysis-worker", worker: "w1", code: "timeout" }],
    ]);
  });

  it("the job lifecycle summaries and the boot line are the only info entries forwarded", () => {
    const { log, seen } = capture();
    const job = log.child({ jobId: "j1", kind: "IMPORT_SYNC", attempt: 1 });
    job.info("job done", { ms: 1200 });
    job.info("job failed", { ms: 5 });
    job.info("job released on stop", { released: true });
    job.info("import page fetched", { page: 3 });
    log.info("worker booting", { appEnv: "test" });
    assert.deepEqual(
      seen.map(([lvl, msg]) => `${lvl} ${msg}`),
      ["info job done", "info job failed", "info job released on stop", "info worker booting"],
    );
    assert.deepEqual(seen[0]![2], { svc: "analysis-worker", worker: "w1", jobId: "j1", kind: "IMPORT_SYNC", attempt: 1, ms: 1200 });
    assert.equal(forwardsInfo("job done"), true);
    assert.equal(forwardsInfo("jobs claimed"), false);
  });

  it("entries below the configured level are not forwarded", () => {
    const { log, seen } = capture("error");
    log.warn("w");
    log.info("job done");
    log.error("e");
    assert.deepEqual(seen.map((s) => s[0]), ["error"]);
  });

  it("a throwing forwarder never breaks the caller", () => {
    const log = createLogger("info", {}, () => undefined, () => {
      throw new Error("sentry down");
    });
    assert.doesNotThrow(() => log.error("still fine"));
    assert.doesNotThrow(() => log.child({ a: 1 }).warn("still fine"));
  });

  it("attributes: primitives only, an Error as its name and code, never its message", () => {
    const error = Object.assign(new TypeError("user text could be here"), { code: "ECONNRESET" });
    assert.deepEqual(
      logAttributesOf({ jobId: "j1", ms: 12, ok: false, id: 9n, error, nested: { a: 1 }, list: [1], none: null, missing: undefined, nan: NaN, long: "x".repeat(300) }),
      { jobId: "j1", ms: 12, ok: false, id: "9", error: "TypeError", error_code: "ECONNRESET", long: "x".repeat(256) },
    );
  });
});
