import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { REMINDER_TIMES } from "@repo/contracts/http/notifications.plain";
import { deriveNotificationColumns } from "@/lib/prefs/derived";
import {
  isWeeklySendHour,
  localDateKey,
  localTrainingDay,
  mergeReminderMinutes,
  nextLocalTime,
  nextRunOfMinute,
  offsetChangesWithin,
  offsetMinutes,
  planReminderRuns,
  quietUtcMinutes,
  REMINDER_MAX_RUNS_PER_DAY,
  reminderBody,
  reminderDedupeKey,
  reminderMinutes,
  reminderRunDedupeKey,
  reminderUtcMinute,
  runsOfMinute,
  weeklyDedupeKey,
  weeklyRunAt,
  zonedToUtc,
} from "./schedule";

const at = (iso: string) => new Date(iso);
const H = 3_600_000;

describe("zone maths", () => {
  it("offsets east of UTC, including 45-minute and half-hour DST zones", () => {
    assert.equal(offsetMinutes("Asia/Kolkata", at("2026-12-02T00:00:00Z")), 330);
    assert.equal(offsetMinutes("Asia/Kathmandu", at("2026-12-02T00:00:00Z")), 345);
    assert.equal(offsetMinutes("America/New_York", at("2026-07-01T00:00:00Z")), -240);
    assert.equal(offsetMinutes("America/New_York", at("2026-12-01T00:00:00Z")), -300);
    assert.equal(offsetMinutes("Australia/Lord_Howe", at("2026-07-01T00:00:00Z")), 630);
    assert.equal(offsetMinutes("Australia/Lord_Howe", at("2026-01-15T00:00:00Z")), 660);
    assert.equal(offsetMinutes("Pacific/Chatham", at("2026-07-01T00:00:00Z")), 765);
    assert.equal(offsetMinutes("Pacific/Chatham", at("2026-01-15T00:00:00Z")), 825);
  });

  it("a wall time inside the spring-forward gap maps to the end of the gap; an ambiguous one to the earlier instant", () => {
    // New York, 8 Mar 2026: 02:00-03:00 does not exist; 1 Nov 2026: 01:00-02:00 happens twice.
    assert.equal(zonedToUtc(2026, 3, 8, 2, 30, "America/New_York").toISOString(), "2026-03-08T07:00:00.000Z");
    assert.equal(zonedToUtc(2026, 11, 1, 1, 30, "America/New_York").toISOString(), "2026-11-01T05:30:00.000Z");
    assert.equal(zonedToUtc(2026, 12, 2, 19, 0, "Asia/Kolkata").toISOString(), "2026-12-02T13:30:00.000Z");
  });

  it("nextLocalTime: strictly after, or at the instant when inclusive", () => {
    const sevenPm = at("2026-12-02T13:30:00Z"); // 19:00 IST
    assert.equal(nextLocalTime("Asia/Kolkata", "19:00", sevenPm).toISOString(), "2026-12-03T13:30:00.000Z");
    assert.equal(nextLocalTime("Asia/Kolkata", "19:00", sevenPm, true).toISOString(), "2026-12-02T13:30:00.000Z");
  });
});

describe("reminderUtcMinute (§8.10 fixtures)", () => {
  it("Kolkata 19:00 → 810; Kathmandu 19:00 → 795", () => {
    assert.equal(reminderUtcMinute("Asia/Kolkata", "19:00", at("2026-12-02T00:00:00Z")), 810);
    assert.equal(reminderUtcMinute("Asia/Kathmandu", "19:00", at("2026-12-02T00:00:00Z")), 795);
  });

  it("New York 19:00 → 1380 in summer (−240), 0 in winter (−300)", () => {
    assert.equal(reminderUtcMinute("America/New_York", "19:00", at("2026-07-01T12:00:00Z")), 1380);
    assert.equal(reminderUtcMinute("America/New_York", "19:00", at("2026-01-15T12:00:00Z")), 0);
  });

  it("Lord Howe (+630/+660) and Chatham (+765/+825)", () => {
    assert.equal(reminderUtcMinute("Australia/Lord_Howe", "19:00", at("2026-07-01T00:00:00Z")), 510);
    assert.equal(reminderUtcMinute("Australia/Lord_Howe", "19:00", at("2026-01-15T00:00:00Z")), 480);
    assert.equal(reminderUtcMinute("Pacific/Chatham", "19:00", at("2026-07-01T00:00:00Z")), 375);
    assert.equal(reminderUtcMinute("Pacific/Chatham", "19:00", at("2026-01-15T00:00:00Z")), 315);
  });

  it("uses the offset at the next occurrence: the night New York leaves DST", () => {
    // 31 Oct 16:00 EDT: the next 19:00 is still EDT. 31 Oct 20:00 EDT: the next 19:00 is 1 Nov, already EST.
    assert.equal(reminderUtcMinute("America/New_York", "19:00", at("2026-10-31T20:00:00Z")), 1380);
    assert.equal(reminderUtcMinute("America/New_York", "19:00", at("2026-11-01T00:00:00Z")), 0);
  });

  it("reminders off → null", () => {
    assert.equal(reminderUtcMinute("Asia/Kolkata", "19:00", at("2026-12-02T00:00:00Z"), false), null);
  });

  it("quiet hours as UTC minutes; off → null", () => {
    assert.deepEqual(quietUtcMinutes("Asia/Kolkata", at("2026-12-02T00:00:00Z")), { quietStartUtcMinute: 990, quietEndUtcMinute: 150 });
    assert.deepEqual(quietUtcMinutes("America/New_York", at("2026-07-01T12:00:00Z")), { quietStartUtcMinute: 120, quietEndUtcMinute: 720 });
    assert.equal(quietUtcMinutes("Asia/Kolkata", at("2026-12-02T00:00:00Z"), false), null);
  });

  it("agrees with the prefs writer's derived columns (WEB/lib/prefs/derived.ts) on every zone, time and season", () => {
    const zones = ["UTC", "Asia/Kolkata", "Asia/Kathmandu", "America/New_York", "Europe/London", "Australia/Lord_Howe", "Pacific/Chatham", "America/St_Johns"];
    const instants = ["2026-01-15T12:00:00Z", "2026-03-08T05:00:00Z", "2026-07-01T00:00:00Z", "2026-10-31T20:00:00Z", "2026-11-01T00:00:00Z", "2026-12-02T23:59:00Z"];
    for (const tz of zones) {
      for (const iso of instants) {
        for (const time of REMINDER_TIMES) {
          const derived = deriveNotificationColumns(
            { channels: { mistakes_due: { push: true } }, reminderTime: time, quietHours: { enabled: true } },
            tz,
            at(iso),
          );
          assert.equal(reminderUtcMinute(tz, time, at(iso)), derived.reminderUtcMinute, `${tz} ${iso} ${time}`);
          assert.deepEqual(quietUtcMinutes(tz, at(iso)), {
            quietStartUtcMinute: derived.quietStartUtcMinute,
            quietEndUtcMinute: derived.quietEndUtcMinute,
          });
        }
      }
    }
  });

  it("the DST pass sees New York's change inside a window and none in Kolkata", () => {
    assert.equal(offsetChangesWithin("America/New_York", at("2026-10-31T12:00:00Z"), at("2026-11-02T12:00:00Z")), true);
    assert.equal(offsetChangesWithin("America/New_York", at("2026-11-02T12:00:00Z"), at("2026-11-04T12:00:00Z")), false);
    assert.equal(offsetChangesWithin("Asia/Kolkata", at("2026-03-01T00:00:00Z"), at("2026-12-01T00:00:00Z")), false);
  });
});

describe("planning reminder runs (§8.11)", () => {
  const from = at("2026-12-02T00:00:00Z");
  const to = at("2026-12-03T02:00:00Z");

  it("occurrences of a minute inside a window, across UTC midnight", () => {
    assert.deepEqual(runsOfMinute(810, from, to).map((d) => d.toISOString()), ["2026-12-02T13:30:00.000Z"]);
    assert.deepEqual(runsOfMinute(30, from, to).map((d) => d.toISOString()), ["2026-12-02T00:30:00.000Z", "2026-12-03T00:30:00.000Z"]);
    assert.equal(nextRunOfMinute(810, at("2026-12-02T14:00:00Z"), to), null);
    assert.throws(() => runsOfMinute(1440, from, to), RangeError);
  });

  it("one run per distinct minute, dedupe key rem:<UTC date>:<m>; empty minutes skipped", () => {
    const runs = planReminderRuns(
      [
        { minute: 810, n: 12 },
        { minute: 795, n: 2 },
        { minute: 600, n: 0 },
      ],
      from,
      at("2026-12-03T00:00:00Z"),
    );
    assert.deepEqual(
      runs.map((r) => [r.dedupeKey, r.runAt.toISOString(), r.members, r.lagMinutes]),
      [
        ["rem:2026-12-02:795", "2026-12-02T13:15:00.000Z", 2, 0],
        ["rem:2026-12-02:810", "2026-12-02T13:30:00.000Z", 12, 0],
      ],
    );
    assert.equal(reminderRunDedupeKey(at("2026-12-03T00:00:00Z"), 0), "rem:2026-12-03:0");
  });

  it("above the cap the closest neighbours merge into the later minute", () => {
    const groups = mergeReminderMinutes(
      [
        { minute: 600, n: 1 },
        { minute: 605, n: 2 },
        { minute: 700, n: 3 },
        { minute: 900, n: 4 },
      ],
      3,
    );
    assert.deepEqual(groups, [
      { minute: 605, minutes: [600, 605], members: 3, lagMinutes: 5 },
      { minute: 700, minutes: [700], members: 3, lagMinutes: 0 },
      { minute: 900, minutes: [900], members: 4, lagMinutes: 0 },
    ]);
  });

  it("the merge never makes a reminder early, and the cap holds", () => {
    // 60 distinct minutes spread over the day (a deterministic pseudo-random set).
    const counts = Array.from({ length: 60 }, (_, i) => ({ minute: (i * 97 + 13) % 1440, n: 1 + (i % 4) }));
    const groups = mergeReminderMinutes(counts);
    assert.equal(groups.length, REMINDER_MAX_RUNS_PER_DAY);
    assert.equal(groups.reduce((s, g) => s + g.members, 0), counts.reduce((s, c) => s + c.n, 0));
    for (const g of groups) for (const m of g.minutes) assert.ok(m <= g.minute, `${m} served at ${g.minute}`);
    assert.equal(new Set(groups.flatMap((g) => g.minutes)).size, 60);
  });

  it("one 26-h window plans the same rows as 26 consecutive 1-h windows", () => {
    const counts = Array.from({ length: 40 }, (_, i) => ({ minute: (i * 211 + 7) % 1440, n: 1 }));
    const start = at("2026-12-02T00:00:00Z").getTime();
    const whole = planReminderRuns(counts, new Date(start), new Date(start + 26 * H));
    const pieces = Array.from({ length: 26 }, (_, h) => planReminderRuns(counts, new Date(start + h * H), new Date(start + (h + 1) * H))).flat();
    const key = (r: { dedupeKey: string; runAt: Date; minutes: number[] }) => `${r.dedupeKey}@${r.runAt.toISOString()}:${r.minutes.join(",")}`;
    assert.deepEqual(pieces.map(key), whole.map(key));
    assert.equal(new Set(whole.map((r) => r.dedupeKey)).size, whole.length);
  });
});

describe("reminder rows and copy", () => {
  it("one dedupe key per member and local date, across a UTC midnight", () => {
    // 19:00 UTC on 2 Dec is 00:30 on 3 Dec in Kolkata and 14:00 on 2 Dec in New York.
    assert.equal(reminderDedupeKey("u_ref1", at("2026-12-02T19:00:00Z"), "Asia/Kolkata"), "mistakes_due:u_ref1:2026-12-03");
    assert.equal(reminderDedupeKey("u_ref1", at("2026-12-02T19:00:00Z"), "America/New_York"), "mistakes_due:u_ref1:2026-12-02");
    assert.equal(localDateKey(at("2026-12-02T18:29:00Z"), "Asia/Kolkata"), "2026-12-02");
  });

  it("body minutes = ceil(due × 0.6), the board's copy", () => {
    assert.equal(reminderMinutes(6), 4);
    assert.equal(reminderMinutes(10), 6);
    assert.equal(reminderMinutes(1), 1);
    assert.equal(reminderMinutes(0), 0);
    assert.equal(reminderBody(6), "6 mistakes are due. About 4 minutes.");
    assert.equal(reminderBody(1), "1 mistake is due. About 1 minute.");
  });

  it("the training day starts at dayStartHour local (02:00 still counts as yesterday)", () => {
    assert.equal(localTrainingDay(at("2026-12-02T20:00:00Z"), "Asia/Kolkata", 4), "2026-12-02"); // 01:30 IST on 3 Dec
    assert.equal(localTrainingDay(at("2026-12-02T23:00:00Z"), "Asia/Kolkata", 4), "2026-12-03"); // 04:30 IST
  });
});

describe("weekly digest (Sunday 18:00 local)", () => {
  it("picks Sunday 18:xx in UTC+5:45", () => {
    // Sunday 6 Dec 2026, 18:00 in Kathmandu = 12:15 UTC.
    assert.equal(isWeeklySendHour(at("2026-12-06T12:15:00Z"), "Asia/Kathmandu"), true);
    assert.equal(isWeeklySendHour(at("2026-12-06T12:14:00Z"), "Asia/Kathmandu"), false);
    assert.equal(isWeeklySendHour(at("2026-12-06T13:14:00Z"), "Asia/Kathmandu"), true);
    assert.equal(isWeeklySendHour(at("2026-12-06T13:15:00Z"), "Asia/Kathmandu"), false);
  });

  it("weeklyRunAt finds the Sunday inside a window and nothing in a window without one", () => {
    assert.equal(weeklyRunAt("Asia/Kathmandu", at("2026-12-06T00:00:00Z"), at("2026-12-07T00:00:00Z"))?.toISOString(), "2026-12-06T12:15:00.000Z");
    assert.equal(weeklyRunAt("America/New_York", at("2026-12-06T00:00:00Z"), at("2026-12-07T02:00:00Z"))?.toISOString(), "2026-12-06T23:00:00.000Z");
    assert.equal(weeklyRunAt("Asia/Kathmandu", at("2026-12-07T00:00:00Z"), at("2026-12-08T00:00:00Z")), null);
  });

  it("one digest per member and ISO week of the local date", () => {
    assert.equal(weeklyDedupeKey("u_ref1", at("2026-12-06T12:15:00Z"), "Asia/Kathmandu"), "weekly_progress:u_ref1:2026-W49");
    // 2026 has 53 ISO weeks: Thursday 31 Dec and Sunday 3 Jan 2027 are both in 2026-W53.
    assert.equal(weeklyDedupeKey("u", at("2026-12-31T12:00:00Z"), "UTC"), "weekly_progress:u:2026-W53");
    assert.equal(weeklyDedupeKey("u", at("2027-01-03T18:00:00Z"), "UTC"), "weekly_progress:u:2026-W53");
    assert.equal(weeklyDedupeKey("u", at("2027-01-04T00:00:00Z"), "UTC"), "weekly_progress:u:2027-W01");
  });
});
