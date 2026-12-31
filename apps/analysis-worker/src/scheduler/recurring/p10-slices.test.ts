// The P10 planner slices (phase-10 plan §12.1 `p10-slices.test`, §7.8, §8.11): reminders → one row per distinct minute
// at each of its instants, deduped, the wake cap never makes a reminder early, and the same rows for a 26-h window as
// for 26 consecutive 1-h windows; weekly rows only on Saturday/Sunday runs, at Sunday 18:00 local, keyed per zone and
// ISO week; the DST recompute follows the next occurrence's offset and changes only stale columns.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localOccurrences, reminderUtcMinute, runsOfMinute } from "@repo/domain/notify/schedule";
import { localDateKey } from "@repo/domain/notify/zone";
import { NotifyRemindersPayloadV1 } from "@repo/contracts/internal/jobs";
import { anyZoneChanges, DST_RUN_USERS, dstReminderRuns, dstUpdateOf, dstZonesToRecompute } from "./p10-dst";
import { reminderRows } from "./p10-reminders";
import { isWeeklyPlanningDay, p10Weekly, weeklyRows } from "./p10-weekly";
import { milestonesBackstopStatement } from "./p10-milestones";

const H = 3_600_000;
const from = new Date("2026-12-05T21:00:00Z");
const to = new Date(from.getTime() + 26 * H);

describe("p10-reminders", () => {
  it("one row per distinct minute at each instant in the window, keyed rem:<UTC date>:<minute>", () => {
    const rows = reminderRows([{ minute: 810, n: 3 }, { minute: 1290, n: 1 }, { minute: 0, n: 0 }], from, to, 24);
    assert.deepEqual(
      rows.map((r) => [r.dedupeKey, r.runAt?.toISOString(), (r.payload as unknown as { minute: number }).minute]),
      [
        ["rem:2026-12-05:1290", "2026-12-05T21:30:00.000Z", 1290],
        ["rem:2026-12-06:810", "2026-12-06T13:30:00.000Z", 810],
        ["rem:2026-12-06:1290", "2026-12-06T21:30:00.000Z", 1290],
      ],
    );
    assert.ok(rows.every((r) => r.kind === "NOTIFY_REMINDERS" && r.priority === 30));
  });

  it("the wake cap merges a minute into the next one (never earlier) and the plan is window-split invariant", () => {
    const counts = Array.from({ length: 30 }, (_, i) => ({ minute: i * 45, n: 1 }));
    const capped = reminderRows(counts, from, to, 24);
    const minutes = new Set(capped.map((r) => (r.payload as unknown as { minute: number }).minute));
    assert.ok(minutes.size <= 24);
    for (const c of counts) {
      // every reminder minute is served at or after its own time of day
      assert.ok([...minutes].some((m) => m >= c.minute), `minute ${c.minute} is served`);
    }
    const hourly = [];
    for (let t = from.getTime(); t < to.getTime(); t += H) hourly.push(...reminderRows(counts, new Date(t), new Date(Math.min(t + H, to.getTime())), 24));
    assert.deepEqual(
      hourly.map((r) => r.dedupeKey).sort(),
      capped.map((r) => r.dedupeKey).sort(),
    );
  });

  it("a DST-shifted zone plans at its new minute (p10-dst runs first and rewrites the column)", () => {
    const before = reminderUtcMinute("America/New_York", "19:00", new Date("2026-10-30T12:00:00Z"));
    const after = reminderUtcMinute("America/New_York", "19:00", new Date("2026-11-01T12:00:00Z"));
    assert.deepEqual([before, after], [23 * 60, 0]);
  });
});

describe("p10-weekly", () => {
  it("adds its read only on Saturday and Sunday runs", () => {
    assert.ok(isWeeklyPlanningDay(new Date("2026-12-05T21:00:00Z")));
    assert.ok(isWeeklyPlanningDay(new Date("2026-12-06T21:00:00Z")));
    assert.ok(!isWeeklyPlanningDay(new Date("2026-12-07T21:00:00Z")));
    const ctx = (iso: string) => ({ now: new Date(iso) }) as Parameters<NonNullable<typeof p10Weekly.statements>>[0];
    assert.equal(p10Weekly.statements!(ctx("2026-12-09T21:00:00Z")).length, 0);
    assert.equal(p10Weekly.statements!(ctx("2026-12-05T21:00:00Z")).length, 1);
  });

  it("plans Sunday 18:00 local per zone inside the window, keyed wk:<tz>:<isoWeek>; UTC+5:45 included", () => {
    const rows = weeklyRows(["Asia/Kolkata", "Asia/Kathmandu", "America/New_York", "Not/AZone"], from, to);
    assert.deepEqual(
      rows.map((r) => [r.dedupeKey, r.runAt?.toISOString()]),
      [
        ["wk:Asia/Kolkata:2026-W49", "2026-12-06T12:30:00.000Z"],
        ["wk:Asia/Kathmandu:2026-W49", "2026-12-06T12:15:00.000Z"],
      ],
    );
    // New York's Sunday 18:00 (23:00 UTC) is the window's end: Sunday's run plans it.
    const sunday = new Date("2026-12-06T21:00:00Z");
    assert.deepEqual(
      weeklyRows(["America/New_York", "Asia/Kolkata"], sunday, new Date(sunday.getTime() + 26 * H)).map((r) => [r.dedupeKey, r.runAt?.toISOString()]),
      [["wk:America/New_York:2026-W49", "2026-12-06T23:00:00.000Z"]],
    );
    assert.deepEqual(weeklyRows(["Asia/Kolkata"], new Date("2026-12-07T21:00:00Z"), new Date("2026-12-08T23:00:00Z")), []);
  });
});

describe("p10-dst", () => {
  it("knows whether any zone changes its offset in a window", () => {
    assert.ok(anyZoneChanges(new Date("2027-03-27T21:00:00Z"), new Date("2027-03-28T23:00:00Z")));
    assert.ok(!anyZoneChanges(new Date("2026-12-02T21:00:00Z"), new Date("2026-12-03T23:00:00Z"), ["Europe/Berlin", "Asia/Kolkata", "America/New_York"]));
  });

  it("recomputes the minutes with the next occurrence's offset; unchanged rows are left alone; reminders off → null", () => {
    const at = new Date("2027-03-27T21:00:00Z");
    const row = { userId: "7", tz: "Europe/Berlin", n: { reminderTime: "19:00" }, r: 18 * 60, qs: 21 * 60, qe: 7 * 60 };
    // 19:00 and 08:00 next fall on 28 March (CEST, +2); 22:00 next is 27 March 22:00 (CET, +1), the instant itself.
    assert.deepEqual(dstUpdateOf(row, at), { userId: "7", reminder: 17 * 60, quietStart: 21 * 60, quietEnd: 6 * 60 });
    assert.equal(dstUpdateOf({ ...row, r: 17 * 60, qs: 21 * 60, qe: 6 * 60 }, at), null);
    const off = dstUpdateOf({ ...row, n: { channels: { mistakes_due: { push: false, email: false } } } }, at);
    assert.equal(off?.reminder, null);
  });

  // verify-1 C1: a reminder whose next occurrence lies between the run before the transition and the transition itself
  // must still be corrected by the run after it. Daily 21:00 UTC runs are simulated across the change; after the run
  // that follows it, the stored minute is the one that holds for the rest of the season.
  const simulate = (tz: string, time: string, firstRun: string, days: number) => {
    const settled = (at: Date) => reminderUtcMinute(tz, time, at);
    let stored = settled(new Date(new Date(firstRun).getTime() - 3 * 24 * H));
    const trace: number[] = [];
    for (let d = 0; d < days; d++) {
      const now = new Date(new Date(firstRun).getTime() + d * 24 * H);
      if (dstZonesToRecompute([tz], now).length === 1) {
        const u = dstUpdateOf({ userId: "1", tz, n: { reminderTime: time }, r: stored, qs: null, qe: null }, now);
        if (u) stored = u.reminder;
      }
      trace.push(stored as number);
    }
    return { stored, trace };
  };

  for (const [tz, time, run, after] of [
    ["America/New_York", "19:00", "2027-03-12T21:00:00Z", 23 * 60], // spring: 19:00 EDT = 23:00 UTC
    ["Europe/London", "21:30", "2027-03-26T21:00:00Z", 20 * 60 + 30], // spring: 21:30 BST = 20:30 UTC
    ["America/Los_Angeles", "19:00", "2026-10-30T21:00:00Z", 3 * 60], // fall back: 19:00 PST = 03:00 UTC
    ["America/New_York", "19:00", "2026-10-30T21:00:00Z", 0], // fall back: 19:00 EST = 00:00 UTC
  ] as const) {
    it(`${tz} ${time}: the run after the change rewrites the minute (never left an hour off)`, () => {
      const { stored, trace } = simulate(tz, time, run, 5);
      assert.equal(stored, after, `trace ${trace.join(",")}`);
      // From the 3rd run on (both runs around the change done) the column holds the new minute.
      assert.deepEqual(trace.slice(3), [after, after]);
    });
  }

  it("the recompute window looks back 8 days (a week of missed runs) and ahead one planning window", () => {
    const now = new Date("2027-03-14T21:00:00Z"); // 14 h after New York's change
    assert.deepEqual(dstZonesToRecompute(["America/New_York", "Asia/Kolkata", "Not/AZone"], now), ["America/New_York"]);
    assert.deepEqual(dstZonesToRecompute(["America/New_York"], new Date("2027-03-16T21:00:00Z")), ["America/New_York"]);
    assert.deepEqual(dstZonesToRecompute(["America/New_York"], new Date("2027-03-21T21:00:00Z")), ["America/New_York"]);
    assert.deepEqual(dstZonesToRecompute(["America/New_York"], new Date("2027-03-23T21:00:00Z")), []);
  });

  // verify-2 C5b: the run on the day after the change is skipped (a deploy, an outage); the next one still repairs it.
  it("a missed run after the change: the following run still rewrites the minute", () => {
    const tz = "America/New_York";
    const sat = new Date("2027-03-13T21:00:00Z");
    let stored = reminderUtcMinute(tz, "19:00", sat); // Sat 19:00 EST = 00:00 UTC
    assert.equal(stored, 0);
    const mon = new Date("2027-03-15T21:00:00Z"); // Sunday's run never happened
    assert.deepEqual(dstZonesToRecompute([tz], mon), [tz]);
    stored = dstUpdateOf({ userId: "1", tz, n: { reminderTime: "19:00" }, r: stored, qs: null, qe: null }, mon)?.reminder ?? stored;
    assert.equal(stored, 23 * 60);
  });

  it("dstReminderRuns: London 21:30 on the spring-forward Sunday gets a scoped run at 20:30 UTC", () => {
    const sat = new Date("2027-03-27T21:00:00Z");
    const runs = dstReminderRuns([{ userId: "42", tz: "Europe/London", reminderTime: "21:30", stored: 21 * 60 + 30 }], sat);
    assert.equal(runs.length, 1);
    const [r] = runs;
    assert.equal(r!.runAt!.toISOString(), "2027-03-28T20:30:00.000Z");
    assert.equal(r!.dedupeKey, "rem:2027-03-28:1290:dst1230");
    assert.deepEqual(NotifyRemindersPayloadV1.parse(r!.payload), { v: 1, day: "2027-03-28", minute: 1290, users: ["42"] });
    // No change in the window, a member with reminders off, or a stored minute that already matches: nothing.
    assert.deepEqual(dstReminderRuns([{ userId: "42", tz: "Europe/London", reminderTime: "21:30", stored: 1290 }], new Date("2027-03-20T21:00:00Z")), []);
    assert.deepEqual(dstReminderRuns([{ userId: "42", tz: "Europe/London", reminderTime: "21:30", stored: null }], sat), []);
  });

  it("dstReminderRuns groups members per instant and splits a group above the payload limit", () => {
    const sat = new Date("2027-03-27T21:00:00Z");
    const members = Array.from({ length: DST_RUN_USERS + 5 }, (_, i) => ({ userId: String(i + 1), tz: "Europe/Lisbon", reminderTime: "21:30", stored: 1290 }));
    const runs = dstReminderRuns(members, sat);
    assert.deepEqual(runs.map((r) => r.dedupeKey), ["rem:2027-03-28:1290:dst1230", "rem:2027-03-28:1290:dst1230:1"]);
    assert.deepEqual(runs.map((r) => (r.payload as unknown as { users: string[] }).users.length), [DST_RUN_USERS, 5]);
  });

  // The whole schedule across each change: daily 21:00 UTC runs recompute (when the zone is in the window) and plan
  // the scoped runs; between two runs the regular runs of the stored minute serve the member; the member's reminder
  // dedupe key (one per local date) keeps the first serving instant of each local day. That instant must be the local
  // reminder time every day: never early, never missed (verify-2 C5a).
  for (const [tz, time, firstRun] of [
    ["Europe/London", "21:30", "2027-03-24T21:00:00Z"],
    ["Europe/Lisbon", "21:30", "2027-03-24T21:00:00Z"],
    ["America/New_York", "19:00", "2027-03-10T21:00:00Z"],
    ["America/New_York", "19:00", "2026-10-28T21:00:00Z"],
    ["America/Los_Angeles", "19:00", "2026-10-28T21:00:00Z"],
    ["Europe/Berlin", "08:00", "2026-10-21T21:00:00Z"],
    ["Australia/Sydney", "21:30", "2027-03-31T21:00:00Z"],
  ] as const) {
    it(`${tz} ${time} from ${firstRun.slice(0, 10)}: every local day is served once, at its local time`, () => {
      const start = new Date(firstRun);
      let stored = reminderUtcMinute(tz, time, start);
      const served: Date[] = [];
      const days = 8;
      for (let d = 0; d < days; d++) {
        const now = new Date(start.getTime() + d * 24 * H);
        if (dstZonesToRecompute([tz], now).length === 1) {
          const u = dstUpdateOf({ userId: "1", tz, n: { reminderTime: time }, r: stored, qs: null, qe: null }, now);
          if (u) stored = u.reminder;
          for (const r of dstReminderRuns([{ userId: "1", tz, reminderTime: time, stored }], now)) served.push(r.runAt!);
        }
        served.push(...runsOfMinute(stored!, now, new Date(now.getTime() + 24 * H)));
      }
      const firstByDay = new Map<string, number>();
      for (const at of served.sort((a, b) => a.getTime() - b.getTime())) {
        const day = localDateKey(at, tz);
        if (!firstByDay.has(day)) firstByDay.set(day, at.getTime());
      }
      const expected = localOccurrences(tz, time, start, new Date(start.getTime() + days * 24 * H));
      for (const at of expected) {
        assert.equal(firstByDay.get(localDateKey(at, tz)), at.getTime(), `${localDateKey(at, tz)}: served at its local ${time}`);
      }
    });
  }
});

describe("p10-milestones", () => {
  it("arms enrolled members who trained or finished a tournament in the window, with the debounced conflict rule", () => {
    const s = milestonesBackstopStatement(new Date("2026-12-05T21:00:00Z"));
    assert.match(s.text, /FROM training_days d/);
    assert.match(s.text, /t\.status = 'COMPLETED'/);
    assert.match(s.text, /EXISTS \(SELECT 1 FROM user_milestones um/);
    assert.match(s.text, /ON CONFLICT \("dedupeKey"\) DO UPDATE SET/);
    assert.equal(s.values[0], "2026-12-05T21:00:00.000Z");
    assert.equal(s.values[1], "2026-12-04T19:00:00.000Z");
  });
});
