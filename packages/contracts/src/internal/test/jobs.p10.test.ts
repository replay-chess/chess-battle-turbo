// P10 job contracts (phase-10 plan §6.1, §7.8): the m10a kinds, the priority names, the dedupe keys and payloads.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AccountPurgePayloadV1,
  ExportBuildPayloadV1,
  JOB_KINDS,
  JOB_MAX_ATTEMPTS,
  JOB_PAYLOADS,
  JOB_PRIORITY,
  MilestonesEvaluatePayloadV1,
  NotifyRemindersPayloadV1,
  NotifyWeeklyPayloadV1,
  P10_JOB_KINDS,
  PAYLOAD_V_MAX_OF,
  PauseEdgePayloadV1,
  RETIRED_JOB_KINDS,
  RUN_JOB_KINDS,
  accountPurgeDedupeKey,
  accountSyncDedupeKey,
  exportDedupeKey,
  milestonesDedupeKey,
  notifyDrainDedupeKey,
  pauseEdgeDedupeKey,
  r2SweepDedupeKey,
  readJobPayload,
  remindersDedupeKey,
  weeklyDedupeKey,
} from "../jobs";

describe("P10 job kinds and priorities", () => {
  it("m10a appends the six kinds after P5's EXTRACT_MISTAKES, in the migration's order", () => {
    // P13's m13a appends BACKUP after them (jobs.test.ts), the billing provider move BILLING_CUSTOMER_SYNC after that.
    assert.deepEqual(JOB_KINDS.slice(11, 17), [
      "MILESTONES_EVALUATE",
      "NOTIFY_DISPATCH",
      "NOTIFY_REMINDERS",
      "NOTIFY_WEEKLY",
      "MEMBERSHIP_PAUSE_EDGE",
      "R2_SWEEP",
    ]);
    assert.equal(JOB_KINDS.at(-1), "BILLING_CUSTOMER_SYNC");
  });

  it("the retired provider-specific sync keeps M3's place and runs the billing sync's handler settings", () => {
    assert.equal(JOB_KINDS[8], "RETIRED_CUSTOMER_SYNC");
    assert.deepEqual([...RETIRED_JOB_KINDS], ["RETIRED_CUSTOMER_SYNC"]);
    assert.equal((P10_JOB_KINDS as readonly string[]).includes("RETIRED_CUSTOMER_SYNC"), false, "never produced");
    assert.equal(RUN_JOB_KINDS.at(-2), "RETIRED_CUSTOMER_SYNC");
    assert.equal(JOB_MAX_ATTEMPTS.RETIRED_CUSTOMER_SYNC, JOB_MAX_ATTEMPTS.BILLING_CUSTOMER_SYNC);
    assert.equal(JOB_PAYLOADS.RETIRED_CUSTOMER_SYNC, JOB_PAYLOADS.BILLING_CUSTOMER_SYNC);
  });

  it("the worker runs the nine P10 kinds after every earlier phase's", () => {
    assert.equal(P10_JOB_KINDS.length, 9);
    // P13's BACKUP and the retired provider sync kind follow them (jobs.p13.test.ts).
    assert.deepEqual(RUN_JOB_KINDS.slice(-11, -2), [...P10_JOB_KINDS]);
    for (const k of P10_JOB_KINDS) {
      assert.ok((JOB_KINDS as readonly string[]).includes(k), k);
      assert.equal(PAYLOAD_V_MAX_OF[k], 1, k);
      assert.ok(JOB_MAX_ATTEMPTS[k] >= 2, k);
      assert.ok(JOB_PAYLOADS[k], k);
    }
  });

  it("the plan's priority names, the provider sync named ACCOUNT_SYNC", () => {
    assert.equal(JOB_PRIORITY.ACCOUNT_PURGE, 90);
    assert.equal(JOB_PRIORITY.EXPORT_BUILD, 70);
    assert.equal(JOB_PRIORITY.PAUSE_EDGE, 60);
    assert.equal(JOB_PRIORITY.NOTIFY, 30);
    assert.equal(JOB_PRIORITY.ACCOUNT_SYNC, 20);
    assert.equal(JOB_PRIORITY.MILESTONES, 10);
    // Provider-neutral: no priority is named after a payment provider.
    assert.deepEqual(Object.keys(JOB_PRIORITY).filter((k) => k.endsWith("_SYNC")), ["ACCOUNT_SYNC"]);
    // The earlier names keep their values.
    assert.equal(JOB_PRIORITY.REVIEW_BATCH, 60);
    assert.equal(JOB_PRIORITY.HOUSEKEEPING, 0);
  });
});

describe("P10 dedupe keys (§7.8)", () => {
  it("formats every key and stays within jobs.dedupeKey's 120 characters", () => {
    assert.equal(milestonesDedupeKey(42n), "ms:42");
    assert.equal(notifyDrainDedupeKey(new Date("2026-12-02T07:05:59.900Z")), "notify-drain:2026-12-02T07:05");
    assert.equal(remindersDedupeKey("2026-12-02", 810), "rem:2026-12-02:810");
    assert.equal(weeklyDedupeKey("Asia/Kolkata", "2026-W49"), "wk:Asia/Kolkata:2026-W49");
    assert.equal(weeklyDedupeKey("America/Argentina/ComodRivadavia", "2026-W01").length <= 120, true);
    assert.equal(pauseEdgeDedupeKey("7", "end", "2026-12-30"), "pause:7:end:2026-12-30");
    assert.equal(r2SweepDedupeKey("2026-12-02"), "cron:R2_SWEEP:2026-12-02");
    assert.equal(exportDedupeKey(9, "2026-12-02"), "export:9:2026-12-02");
    assert.equal(accountPurgeDedupeKey("cmabc123def456ghi789jkl0"), "purge:cmabc123def456ghi789jkl0");
    assert.equal(accountSyncDedupeKey(3n), "billingcust:3");
  });

  it("rejects malformed parts", () => {
    assert.throws(() => milestonesDedupeKey("0"), /not a user id/);
    assert.throws(() => milestonesDedupeKey("abc"), /not a user id/);
    assert.throws(() => remindersDedupeKey("2026-12-02", 1440), /bad minute/);
    assert.throws(() => remindersDedupeKey("2026-13-02", 10), /yyyy-mm-dd/);
    assert.throws(() => weeklyDedupeKey("Asia/Kolkata; drop", "2026-W49"), /bad zone/);
    assert.throws(() => weeklyDedupeKey("UTC", "2026-49"), /bad week/);
    assert.throws(() => pauseEdgeDedupeKey(1, "middle" as "start", "2026-12-02"), /bad edge/);
    assert.throws(() => accountPurgeDedupeKey("short"), /bad deletion id/);
    assert.throws(() => notifyDrainDedupeKey(new Date("nope")), /invalid date/);
  });
});

describe("P10 payloads", () => {
  it("parse the planned shapes with decimal-string ids", () => {
    assert.deepEqual(MilestonesEvaluatePayloadV1.parse({ v: 1, userId: "5", trigger: "backfill", silent: true }), {
      v: 1,
      userId: "5",
      trigger: "backfill",
      silent: true,
    });
    assert.equal(MilestonesEvaluatePayloadV1.safeParse({ v: 1, userId: 5, trigger: "backfill" }).success, false);
    assert.equal(NotifyRemindersPayloadV1.safeParse({ v: 1, day: "2026-12-02", minute: 1439 }).success, true);
    assert.equal(NotifyRemindersPayloadV1.safeParse({ v: 1, day: "2026-12-02", minute: 1440 }).success, false);
    assert.equal(NotifyWeeklyPayloadV1.safeParse({ v: 1, timeZone: "Pacific/Chatham", isoWeek: "2026-W53" }).success, true);
    assert.equal(PauseEdgePayloadV1.safeParse({ v: 1, userId: "1", edge: "start" }).success, true);
    assert.equal(ExportBuildPayloadV1.safeParse({ v: 1, userId: "1", exportRef: "cmexport0000000000000001" }).success, true);
    assert.equal(AccountPurgePayloadV1.safeParse({ v: 1, deletionId: "cmdel00000000000000000001" }).success, true);
  });

  it("an older reader releases a newer payload and fails a broken one", () => {
    assert.deepEqual(readJobPayload("ACCOUNT_PURGE", { v: 2, deletionId: "x" }), { ok: false, reason: "newer" });
    assert.deepEqual(readJobPayload("NOTIFY_DISPATCH", { v: 1 }), { ok: false, reason: "invalid" });
    assert.equal(readJobPayload("R2_SWEEP", { v: 1, day: "2026-12-02" }).ok, true);
  });
});
