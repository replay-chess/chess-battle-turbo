// fix-r27 (audit item 9): `worker.backup.last_success_age_s` from the remembered time of the last copy, read once from
// audit_logs after a restart; never a failure of the job.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Db, Statement } from "../db/client";
import { silentLogger } from "../obs/log";
import { Metrics } from "../obs/metrics";
import { RecordingTelemetry } from "../obs/telemetry";
import { FakeClock } from "../scheduler/clock";
import { LAST_BACKUP_STATEMENT, gaugeBackupAge } from "./backup";

const T0 = Date.UTC(2026, 11, 31, 21, 0, 0);

function setup(rows: () => Promise<unknown[]>) {
  const clock = new FakeClock(T0);
  const metrics = new Metrics({ workerId: "w", bootId: "b", version: "0", profile: "p" }, T0);
  const telemetry = new RecordingTelemetry();
  const statements: Statement[] = [];
  const db = { query: async (s: Statement) => (statements.push(s), rows()), batch: async () => [] } as unknown as Db;
  return { ctx: { metrics, telemetry, clock, db, log: silentLogger }, metrics, telemetry, statements };
}

describe("backup age gauge", () => {
  it("reads the last copy's time once, then answers from memory", async () => {
    const s = setup(async () => [{ ms: T0 - 24 * 3_600_000 }]);
    await gaugeBackupAge(s.ctx);
    await gaugeBackupAge(s.ctx);
    assert.deepEqual(s.statements, [LAST_BACKUP_STATEMENT]);
    assert.deepEqual(
      s.telemetry.named("worker.backup.last_success_age_s").map((m) => [m.kind, m.value]),
      [["gauge", 86_400], ["gauge", 86_400]],
    );
    assert.match(LAST_BACKUP_STATEMENT.text, /action = 'backup\.completed'/);
  });

  it("no copy yet: nothing is sent", async () => {
    const s = setup(async () => []);
    await gaugeBackupAge(s.ctx);
    assert.equal(s.telemetry.metrics.length, 0);
    assert.equal(s.metrics.lastBackupOkAtMs, null);
  });

  it("a failing read never throws", async () => {
    const s = setup(async () => Promise.reject(new Error("db down")));
    await assert.doesNotReject(gaugeBackupAge(s.ctx));
    assert.equal(s.telemetry.metrics.length, 0);
  });
});
