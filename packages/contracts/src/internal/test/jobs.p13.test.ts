// P13 job contracts (phase-13 plan §6.1, §7.6): the BACKUP kind, its retries, dedupe keys and payload.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BACKUP_RETRY_SEC,
  BackupPayloadV1,
  JOB_KINDS,
  JOB_MAX_ATTEMPTS,
  JOB_PAYLOADS,
  P13_JOB_KINDS,
  PAYLOAD_V_MAX_OF,
  RUN_JOB_KINDS,
  backupDedupeKey,
  manualBackupDedupeKey,
  readJobPayload,
} from "../jobs";

describe("P13 BACKUP job contract", () => {
  it("BACKUP is the kind m13a adds (the billing provider move appends one after it) and the last kind a worker of this build runs", () => {
    assert.deepEqual([...P13_JOB_KINDS], ["BACKUP"]);
    assert.deepEqual(JOB_KINDS.slice(-2), ["BACKUP", "BILLING_CUSTOMER_SYNC"]);
    assert.deepEqual(RUN_JOB_KINDS.slice(-1), ["BACKUP"]);
    assert.equal(new Set(RUN_JOB_KINDS).size, RUN_JOB_KINDS.length, "no kind is run twice");
  });

  it("four attempts (the first try and three retries) 15 minutes apart, payload v1", () => {
    assert.equal(JOB_MAX_ATTEMPTS.BACKUP, 4);
    assert.equal(BACKUP_RETRY_SEC, 15 * 60);
    assert.equal(PAYLOAD_V_MAX_OF.BACKUP, 1);
    assert.equal(JOB_PAYLOADS.BACKUP, BackupPayloadV1);
  });

  it("dedupe keys: backup:<day> for the scheduled row, backup:manual:<utc seconds> for a manual run", () => {
    assert.equal(backupDedupeKey("2026-12-16"), "backup:2026-12-16");
    assert.throws(() => backupDedupeKey("2026-12-16T21:00"), /yyyy-mm-dd/);
    assert.equal(manualBackupDedupeKey(new Date("2026-12-16T09:05:07.123Z")), "backup:manual:20261216T090507Z");
    assert.throws(() => manualBackupDedupeKey(new Date("nope")), /invalid Date/);
    assert.ok(manualBackupDedupeKey(new Date()).length <= 120);
  });

  it("payload: a day, optionally manual; anything else is invalid, a later version is released", () => {
    assert.deepEqual(readJobPayload("BACKUP", { v: 1, day: "2026-12-16" }), { ok: true, payload: { v: 1, day: "2026-12-16" } });
    assert.deepEqual(readJobPayload("BACKUP", { v: 1, day: "2026-12-16", manual: true }), {
      ok: true,
      payload: { v: 1, day: "2026-12-16", manual: true },
    });
    assert.deepEqual(readJobPayload("BACKUP", { v: 1, day: "2026-12-16", manual: false }), { ok: false, reason: "invalid" });
    assert.deepEqual(readJobPayload("BACKUP", { v: 1 }), { ok: false, reason: "invalid" });
    assert.deepEqual(readJobPayload("BACKUP", { v: 2, day: "2026-12-16" }), { ok: false, reason: "newer" });
  });
});
