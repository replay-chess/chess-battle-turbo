// Backup keys, ISO weeks, retention and the shrink guard (phase-13 plan §8.6, §12.1 `keys.test.ts`).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyKey,
  dailyKey,
  DAILY_KEEP_DAYS,
  isoWeek,
  isShrunk,
  isWeeklyDay,
  manualKey,
  previousCopy,
  selectRetention,
  tmpKey,
  weeklyKey,
  WEEKLY_KEEP_DAYS,
  type BackupObject,
} from "./keys";

const P = "neon/production";
const DAY = 86_400_000;
const at = (iso: string) => new Date(iso);
const obj = (key: string, size = 100, lastModified: Date | null = null): BackupObject => ({ key, size, lastModified });

describe("backup keys", () => {
  it("daily key from the UTC date; a manual run gets its own key under daily/", () => {
    assert.equal(dailyKey(P, "2026-12-16"), "neon/production/daily/2026-12-16.dump.age");
    assert.throws(() => dailyKey(P, "2026-13-01"), /yyyy-mm-dd/);
    assert.equal(manualKey("neon/dev", at("2026-12-16T09:05:07.900Z")), "neon/dev/daily/2026-12-16-manual-090507.dump.age");
    assert.equal(tmpKey(P, "123", 2), "neon/production/tmp/123-2.dump.age");
    assert.throws(() => tmpKey(P, "1;x", 1), /bigint/);
  });

  it("weekly key by ISO week: 2027-01-03 (a Sunday) → 2026-W53; Sundays only", () => {
    assert.deepEqual(isoWeek(at("2027-01-03T21:00:00Z")), { year: 2026, week: 53 });
    assert.equal(weeklyKey(P, at("2027-01-03T21:00:00Z")), "neon/production/weekly/2026-W53.dump.age");
    assert.equal(weeklyKey(P, at("2026-12-20T21:00:00Z")), "neon/production/weekly/2026-W51.dump.age");
    assert.deepEqual(isoWeek(at("2027-01-04T00:00:00Z")), { year: 2027, week: 1 });
    assert.deepEqual(isoWeek(at("2021-01-03T00:00:00Z")), { year: 2020, week: 53 });
    assert.equal(isWeeklyDay("2027-01-03"), true);
    assert.equal(isWeeklyDay("2026-12-16"), false);
  });

  it("classifies keys and dates weekly copies by their ISO week's Sunday", () => {
    assert.deepEqual(classifyKey(P, dailyKey(P, "2026-12-16")), { kind: "daily", dayMs: Date.parse("2026-12-16T00:00:00Z") });
    assert.equal(classifyKey(P, manualKey(P, at("2026-12-16T10:00:00Z"))).kind, "manual");
    assert.deepEqual(classifyKey(P, "neon/production/weekly/2026-W53.dump.age"), { kind: "weekly", dayMs: Date.parse("2027-01-03T00:00:00Z") });
    assert.equal(classifyKey(P, "neon/production/tmp/9-1.dump.age").kind, "tmp");
    for (const k of ["neon/production/daily/notes.txt", "neon/production/weekly/2026-W54.dump.age", "neon/production/legacy/x.sql.gz", "neon/dev/daily/2026-12-16.dump.age"]) {
      assert.equal(classifyKey(P, k).kind, "other", k);
    }
  });
});

describe("retention", () => {
  const now = at("2026-12-20T21:04:00Z"); // a Sunday
  const days = (n: number) => new Date(now.getTime() - n * DAY).toISOString().slice(0, 10);

  it("deletes daily copies more than 14 days old and weekly ones more than 28 days old, never others", () => {
    const objects = [
      obj(dailyKey(P, days(0)), 1000),
      obj(dailyKey(P, days(DAILY_KEEP_DAYS)), 1000), // exactly 14 days: kept (the lock allows nothing earlier)
      obj(dailyKey(P, days(DAILY_KEEP_DAYS + 1)), 1000), // 15 days: deleted
      obj(manualKey(P, new Date(now.getTime() - 20 * DAY)), 1000), // a manual copy follows the daily rule
      obj("neon/production/weekly/2026-W47.dump.age", 1000), // Sunday 2026-11-22: 28 days → kept
      obj("neon/production/weekly/2026-W46.dump.age", 1000), // Sunday 2026-11-15: 35 days → deleted
      obj("neon/production/tmp/7-1.dump.age", 5, new Date(now.getTime() - 2 * DAY)), // stale tmp → deleted
      obj("neon/production/tmp/8-1.dump.age", 5, new Date(now.getTime() - 3_600_000)), // fresh tmp → kept
      obj("neon/production/legacy/2026-11-01.sql.gz", 7), // unknown shape → never deleted
    ];
    const plan = selectRetention({ prefix: P, objects, now, todayPlainBytes: 10_000, previousPlainBytes: 10_000, keep: [dailyKey(P, days(0))] });
    assert.deepEqual(plan.delete, [
      dailyKey(P, days(DAILY_KEEP_DAYS + 1)),
      manualKey(P, new Date(now.getTime() - 20 * DAY)),
      "neon/production/tmp/7-1.dump.age",
      "neon/production/weekly/2026-W46.dump.age",
    ].sort());
    assert.equal(plan.suspectShrink, false);
    // backupsTotalBytes sums the listing minus what goes: 1000 × 3 kept dailies/weeklies + 5 + 7
    assert.equal(plan.totalBytes, 1000 + 1000 + 1000 + 5 + 7);
    assert.ok(WEEKLY_KEEP_DAYS === 28 && DAILY_KEEP_DAYS === 14);
  });

  it("a copy written late (a backup:<D> row that ran days later) ages from its creation: the bucket lock still holds it", () => {
    // backup:<D-16> ran 3 days ago after a worker outage: its key says 16 days, its lock (14 d from creation) runs
    // another 11 days. Asking R2 to delete it would be refused (verify-1 correctness F2).
    const late = obj(dailyKey(P, days(16)), 1000, new Date(now.getTime() - 3 * DAY));
    const onTime = obj(dailyKey(P, days(17)), 1000, new Date(now.getTime() - 17 * DAY));
    const lateWeekly = obj("neon/production/weekly/2026-W46.dump.age", 1000, new Date(now.getTime() - 20 * DAY)); // Sunday 11-15 (35 d), copied 20 d ago
    const plan = selectRetention({ prefix: P, objects: [late, onTime, lateWeekly], now, todayPlainBytes: 1000, previousPlainBytes: 1000 });
    assert.deepEqual(plan.delete, [onTime.key]);
    // once the lock is over it goes (written 15 days ago: older than the 14-day keep)
    const later = obj(dailyKey(P, days(30)), 1000, new Date(now.getTime() - 15 * DAY));
    assert.deepEqual(selectRetention({ prefix: P, objects: [later], now, todayPlainBytes: 1, previousPlainBytes: null }).delete, [later.key]);
  });

  it("`keep` is never deleted, even when its age would select it (the object this run just wrote for an older day)", () => {
    const catchUp = obj(dailyKey(P, days(DAILY_KEEP_DAYS + 5)), 1000); // no lastModified: aged by its key only
    const weekly = obj("neon/production/weekly/2026-W40.dump.age", 1000);
    const other = obj(dailyKey(P, days(DAILY_KEEP_DAYS + 6)), 1000);
    const all = [catchUp, weekly, other];
    assert.deepEqual(selectRetention({ prefix: P, objects: all, now, todayPlainBytes: 1000, previousPlainBytes: 1000 }).delete, [other.key, catchUp.key, weekly.key].sort());
    const plan = selectRetention({ prefix: P, objects: all, now, todayPlainBytes: 1000, previousPlainBytes: 1000, keep: [catchUp.key, weekly.key] });
    assert.deepEqual(plan.delete, [other.key]);
    assert.equal(plan.totalBytes, 2000);
  });

  it("the shrink guard deletes nothing (and still reports the total)", () => {
    const objects = [obj(dailyKey(P, days(0)), 690), obj(dailyKey(P, days(30)), 1000), obj("neon/production/weekly/2026-W40.dump.age", 1000)];
    const plan = selectRetention({ prefix: P, objects, now, todayPlainBytes: 690, previousPlainBytes: 1000 });
    assert.equal(plan.suspectShrink, true);
    assert.deepEqual(plan.delete, []);
    assert.equal(plan.totalBytes, 2690);
  });

  it("shrink: 71 % is fine, 69 % is suspect; no previous copy means no guard", () => {
    assert.equal(isShrunk(710, 1000), false);
    assert.equal(isShrunk(690, 1000), true);
    assert.equal(isShrunk(1, null), false);
    assert.equal(isShrunk(1, 0), false);
  });

  it("the previous copy is the newest other daily or manual key", () => {
    const objects = [
      obj(dailyKey(P, days(0)), 1),
      obj(dailyKey(P, days(2)), 2),
      obj(manualKey(P, new Date(now.getTime() - DAY)), 3, new Date(now.getTime() - DAY)),
      obj("neon/production/weekly/2026-W51.dump.age", 4),
    ];
    assert.equal(previousCopy(P, objects, [dailyKey(P, days(0))])?.size, 3);
    assert.equal(previousCopy(P, [obj(dailyKey(P, days(0)))], [dailyKey(P, days(0))]), null);
  });
});
