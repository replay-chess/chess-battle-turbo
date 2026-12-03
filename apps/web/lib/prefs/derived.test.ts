// Derived notification columns (phase-10 plan §8.10 fixtures, §12.1): reminder minute in half-hour and 45-minute zones,
// both sides of DST in New York, Lord Howe (30-minute DST) and Chatham (+12:45/+13:45), quiet hours, opt-ins.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deriveNotificationColumns,
  nextLocal,
  offsetMinutes,
  optIns,
  parseLocalTime,
  utcMinuteOf,
  zonesWithOffsetChange,
  type NotificationPrefsInput,
} from "./derived";

const SUMMER = new Date("2026-07-01T00:00:00Z");
const WINTER = new Date("2026-01-15T00:00:00Z");
const on = (reminderTime = "19:00"): NotificationPrefsInput => ({
  channels: {
    mistakes_due: { push: true, email: false },
    weekly_progress: { push: false, email: true },
    challenge: { push: true, email: false },
  },
  reminderTime,
  quietHours: { enabled: true },
});

describe("offsets", () => {
  it("reads Intl shortOffset in minutes east of UTC", () => {
    assert.equal(offsetMinutes("Asia/Kolkata", SUMMER), 330);
    assert.equal(offsetMinutes("Asia/Kathmandu", SUMMER), 345);
    assert.equal(offsetMinutes("America/New_York", SUMMER), -240);
    assert.equal(offsetMinutes("America/New_York", WINTER), -300);
    assert.equal(offsetMinutes("Australia/Lord_Howe", SUMMER), 630);
    assert.equal(offsetMinutes("Australia/Lord_Howe", WINTER), 660);
    assert.equal(offsetMinutes("Pacific/Chatham", SUMMER), 765);
    assert.equal(offsetMinutes("Pacific/Chatham", WINTER), 825);
    assert.equal(offsetMinutes("UTC", SUMMER), 0);
  });

  it("parses hh:mm", () => {
    assert.equal(parseLocalTime("19:00"), 1140);
    assert.equal(parseLocalTime("08:00"), 480);
    assert.throws(() => parseLocalTime("24:00"), /not hh:mm/);
  });
});

describe("reminder minute (plan fixtures)", () => {
  it("Kolkata 19:00 → 810, Kathmandu 19:00 → 795", () => {
    assert.equal(utcMinuteOf("Asia/Kolkata", 1140, SUMMER), 810);
    assert.equal(utcMinuteOf("Asia/Kathmandu", 1140, SUMMER), 795);
  });

  it("New York 19:00 → 1380 in summer (−240) and 0 in winter (−300)", () => {
    assert.equal(utcMinuteOf("America/New_York", 1140, SUMMER), 1380);
    assert.equal(utcMinuteOf("America/New_York", 1140, WINTER), 0);
  });

  it("Lord Howe (+630/+660) and Chatham (+765/+825)", () => {
    assert.equal(utcMinuteOf("Australia/Lord_Howe", 1140, SUMMER), 510);
    assert.equal(utcMinuteOf("Australia/Lord_Howe", 1140, WINTER), 480);
    assert.equal(utcMinuteOf("Pacific/Chatham", 1140, SUMMER), 375);
    assert.equal(utcMinuteOf("Pacific/Chatham", 1140, WINTER), 315);
  });

  it("uses the offset at the NEXT local occurrence: the evening before New York's fall-back day", () => {
    // 2026-11-01 06:00 UTC is 01:00 EST (just after the change); the next 19:00 is in EST.
    assert.equal(utcMinuteOf("America/New_York", 1140, new Date("2026-10-31T22:00:00Z")), 1380, "Oct 31 19:00 EDT still ahead");
    assert.equal(utcMinuteOf("America/New_York", 1140, new Date("2026-11-01T00:00:00Z")), 0, "next 19:00 is Nov 1, EST");
  });

  it("nextLocal skips a wall time that does not exist (spring-forward gap)", () => {
    // New York jumps 02:00 → 03:00 on 2026-03-08: 02:30 that day does not exist.
    const from = new Date("2026-03-08T05:00:00Z"); // 00:00 EST
    assert.equal(nextLocal("America/New_York", 150, from).toISOString(), "2026-03-09T06:30:00.000Z");
    assert.equal(nextLocal("Asia/Kolkata", 1140, new Date("2026-07-01T13:30:00Z")).toISOString(), "2026-07-01T13:30:00.000Z", "at `from` counts");
  });
});

describe("deriveNotificationColumns", () => {
  it("computes every column, reminders on via push or email", () => {
    assert.deepEqual(deriveNotificationColumns(on(), "Asia/Kolkata", SUMMER), {
      reminderUtcMinute: 810,
      quietStartUtcMinute: 990, // 22:00 IST = 16:30 UTC
      quietEndUtcMinute: 150, // 08:00 IST = 02:30 UTC
      emailOptIns: ["WEEKLY_PROGRESS"],
      pushOptIns: ["CHALLENGE", "MISTAKES_DUE"],
    });
    const emailOnly = {
      ...on("08:00"),
      channels: { mistakes_due: { push: false, email: true } },
    };
    assert.equal(deriveNotificationColumns(emailOnly, "America/New_York", SUMMER).reminderUtcMinute, 720);
  });

  it("nulls the reminder when both mistakes_due channels are off, and quiet hours when disabled", () => {
    const off = {
      channels: { mistakes_due: { push: false, email: false } },
      quietHours: { enabled: false },
    };
    const d = deriveNotificationColumns(off, "Asia/Kolkata", SUMMER);
    assert.equal(d.reminderUtcMinute, null);
    assert.equal(d.quietStartUtcMinute, null);
    assert.equal(d.quietEndUtcMinute, null);
    assert.deepEqual(d.pushOptIns, []);
  });

  it("defaults: 19:00 reminder and quiet hours on; an unknown zone reads as UTC; empty prefs opt into nothing", () => {
    const d = deriveNotificationColumns({ channels: { mistakes_due: { push: true } } }, "Mars/Olympus", SUMMER);
    assert.equal(d.reminderUtcMinute, 1140);
    assert.equal(d.quietStartUtcMinute, 1320);
    assert.equal(d.quietEndUtcMinute, 480);
    assert.deepEqual(deriveNotificationColumns(null, "UTC", SUMMER).emailOptIns, []);
    assert.deepEqual(optIns({}, "push"), []);
  });
});

describe("zonesWithOffsetChange (the p10-dst slice input)", () => {
  it("finds zones whose offset moves inside the window", () => {
    const from = new Date("2026-10-31T21:00:00Z");
    const to = new Date("2026-11-01T23:00:00Z");
    assert.deepEqual(zonesWithOffsetChange(["Asia/Kolkata", "America/New_York", "Europe/London", "Nope/Zone"], from, to), ["America/New_York"]);
  });
});
