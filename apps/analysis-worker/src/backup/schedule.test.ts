// When BACKUP runs (phase-13 plan §7.4, §7.6, §12.1 `schedule.test.ts`): the 21:00 UTC times of a window, the row
// shape, the next row a job's final batch inserts (never in the past, never twice: ON CONFLICT DO NOTHING). The
// database half (the final batch's insert is a no-op the second time) runs on Postgres in pgdump.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { BACKUP_HOUR_UTC, backupRow, backupTimes, followingRow, followingRowStatement, nextBackupAt } from "./schedule";

describe("backup schedule", () => {
  it("21:00 UTC, the HOUSEKEEPING hour", () => {
    assert.equal(BACKUP_HOUR_UTC, 21);
  });

  it("every 21:00 UTC inside [from, to]", () => {
    const from = new Date("2026-12-16T22:00:00Z");
    assert.deepEqual(backupTimes({ from, to: new Date(from.getTime() + 26 * 3_600_000) }).map((d) => d.toISOString()), ["2026-12-17T21:00:00.000Z"]);
    assert.deepEqual(
      backupTimes({ from: new Date("2026-12-16T00:00:00Z"), to: new Date("2026-12-18T21:00:00Z") }).map((d) => d.toISOString()),
      ["2026-12-16T21:00:00.000Z", "2026-12-17T21:00:00.000Z", "2026-12-18T21:00:00.000Z"],
    );
  });

  it("the row of a day: BACKUP, HOUSEKEEPING priority, 4 attempts, payload {v, day}, runAt that day at 21:00", () => {
    assert.deepEqual(backupRow(new Date("2026-12-16T03:00:00Z")), {
      kind: "BACKUP",
      priority: JOB_PRIORITY.HOUSEKEEPING,
      payload: { v: 1, day: "2026-12-16" },
      dedupeKey: "backup:2026-12-16",
      runAt: new Date("2026-12-16T21:00:00.000Z"),
      maxAttempts: JOB_MAX_ATTEMPTS.BACKUP,
    });
  });

  it("next 21:00 strictly after a time", () => {
    assert.equal(nextBackupAt(new Date("2026-12-16T20:59:59Z")).toISOString(), "2026-12-16T21:00:00.000Z");
    assert.equal(nextBackupAt(new Date("2026-12-16T21:00:00Z")).toISOString(), "2026-12-17T21:00:00.000Z");
  });

  it("the following row is the next day's; a job that ran days late plans the next 21:00 from now, never the past", () => {
    assert.equal(followingRow("2026-12-16", new Date("2026-12-16T21:03:00Z")).dedupeKey, "backup:2026-12-17");
    assert.equal(followingRow("2026-12-16", new Date("2026-12-17T00:30:00Z")).dedupeKey, "backup:2026-12-17");
    const late = followingRow("2026-12-10", new Date("2026-12-16T22:00:00Z"));
    assert.equal(late.dedupeKey, "backup:2026-12-17");
    assert.equal(late.runAt?.toISOString(), "2026-12-17T21:00:00.000Z");
  });

  it("the final batch's insert keeps an existing row (ON CONFLICT (\"dedupeKey\") DO NOTHING)", () => {
    const s = followingRowStatement("2026-12-16", new Date("2026-12-16T21:01:00Z"));
    assert.match(s.text, /ON CONFLICT \("dedupeKey"\) DO NOTHING/);
    assert.ok(s.values.includes("backup:2026-12-17"));
    assert.ok(s.values.includes("BACKUP"));
  });
});
