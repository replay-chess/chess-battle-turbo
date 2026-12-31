// lib/system/notice.ts (phase-11 plan §12.1 `notice.test.ts`, §8.12): the shape check, the resolved grace, countdown /
// progress / negative handling, Retry-After, the local-time label with fixed zones, banner kinds and copy.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NOTICE_RESOLVED_GRACE_MS as CONTRACT_GRACE, SystemNoticeV1 } from "@repo/contracts/http/system";
import { systemNoticeEndpoints } from "@repo/contracts/http/registry";
import {
  NOTICE_PATH,
  NOTICE_RESOLVED_GRACE_MS,
  areasComeBackLabel,
  backAroundLine,
  dayWord,
  dismissKey,
  footnoteLine,
  formatLeft,
  liveNotice,
  maintenancePageState,
  msLeft,
  noticeAffects,
  noticeBannerKind,
  noticeBannerText,
  noticeOf,
  refusedToastLine,
  retryAfterSecFor,
  retryAtFor,
  timeLabel,
  windowProgress,
  type SystemNoticeV1 as Notice,
} from "./notice";

const N: Notice = {
  v: 1,
  id: "2026-11-20-db-move",
  mode: "active",
  startsAt: "2026-11-20T13:30:00Z",
  endsAt: "2026-11-20T14:00:00Z",
  message: "We’re moving games to faster servers.",
  affects: ["all"],
};
const at = (iso: string) => Date.parse(iso);

describe("contract parity", () => {
  test("the grace and the path match the contract and the registry", () => {
    assert.equal(NOTICE_RESOLVED_GRACE_MS, CONTRACT_GRACE);
    assert.equal(NOTICE_PATH, systemNoticeEndpoints.notice.path);
  });
  test("noticeOf accepts what SystemNoticeV1 accepts and refuses broken shapes", () => {
    assert.ok(SystemNoticeV1.safeParse(N).success);
    assert.deepEqual(noticeOf(N), N);
    assert.deepEqual(noticeOf({ ...N, statusUrl: "https://status.example.com" })?.statusUrl, "https://status.example.com");
    for (const bad of [null, "x", [], { ...N, v: 2 }, { ...N, id: "" }, { ...N, mode: "later" }, { ...N, endsAt: "soon" }, { ...N, affects: [] }, { ...N, affects: ["db"] }, { ...N, message: "x".repeat(201) }, { ...N, statusUrl: "javascript:alert(1)" }]) {
      assert.equal(noticeOf(bad), null, JSON.stringify(bad)?.slice(0, 60));
    }
  });
});

describe("liveNotice and areas", () => {
  test("resolved within 10 min of its end stays; later reads as none; others always stay", () => {
    const resolved = { ...N, mode: "resolved" as const };
    assert.equal(liveNotice(resolved, at("2026-11-20T14:10:00Z")), resolved);
    assert.equal(liveNotice(resolved, at("2026-11-20T14:10:01Z")), null);
    assert.equal(liveNotice({ ...N, mode: "active" }, at("2026-11-21T00:00:00Z"))?.mode, "active");
    assert.equal(liveNotice(null, 0), null);
  });
  test("noticeAffects: only active; all covers every area", () => {
    assert.equal(noticeAffects(N, "coach"), true);
    assert.equal(noticeAffects({ ...N, affects: ["online"] }, "online"), true);
    assert.equal(noticeAffects({ ...N, affects: ["online"] }, "import"), false);
    assert.equal(noticeAffects({ ...N, mode: "scheduled" }, "online"), false);
    assert.equal(noticeAffects(null, "all"), false);
  });
});

describe("countdown maths (§8.12)", () => {
  test("mm:ss under an hour, h:mm:ss above, never negative", () => {
    assert.equal(formatLeft(42 * 60_000), "42:00");
    assert.equal(formatLeft(61_500), "01:02");
    assert.equal(formatLeft(3_600_000), "1:00:00");
    assert.equal(formatLeft(2 * 3_600_000 + 5 * 60_000 + 9_000), "2:05:09");
    assert.equal(formatLeft(-5_000), "00:00");
    assert.equal(formatLeft(Number.NaN), "00:00");
    assert.equal(msLeft(N, at("2026-11-20T14:05:00Z")), 0);
  });
  test("progress clamps to 0..1", () => {
    assert.equal(windowProgress(N, at("2026-11-20T13:00:00Z")), 0);
    assert.equal(windowProgress(N, at("2026-11-20T13:45:00Z")), 0.5);
    assert.equal(windowProgress(N, at("2026-11-20T15:00:00Z")), 1);
    assert.equal(windowProgress({ startsAt: N.endsAt, endsAt: N.endsAt }, at("2026-11-20T14:00:00Z")), 1);
  });
  test("Retry-After = max(60, ceil(left s)); retryAt = endsAt while ahead", () => {
    assert.equal(retryAfterSecFor(N, at("2026-11-20T13:45:00Z")), 900);
    assert.equal(retryAfterSecFor(N, at("2026-11-20T13:59:30Z")), 60);
    assert.equal(retryAfterSecFor(N, at("2026-11-20T15:00:00Z")), 60);
    assert.equal(retryAfterSecFor(N, at("2026-11-20T13:44:59.500Z")), 901);
    assert.equal(retryAtFor(N, at("2026-11-20T13:45:00Z")), "2026-11-20T14:00:00.000Z");
    assert.equal(retryAtFor(N, at("2026-11-20T14:30:00Z")), "2026-11-20T14:31:00.000Z");
  });
  test("page states: loading, countdown, overrun (past endsAt, still active), back (resolved, none, a future scheduled)", () => {
    assert.equal(maintenancePageState(null, false, 0), "loading");
    assert.equal(maintenancePageState(N, true, at("2026-11-20T13:45:00Z")), "countdown");
    assert.equal(maintenancePageState(N, true, at("2026-11-20T14:00:00Z")), "overrun");
    assert.equal(maintenancePageState({ ...N, mode: "resolved" }, true, at("2026-11-20T14:01:00Z")), "back");
    assert.equal(maintenancePageState(null, true, 0), "back");
    assert.equal(maintenancePageState({ ...N, mode: "scheduled" }, true, at("2026-11-20T12:00:00Z")), "back");
  });
});

describe("time labels with a fixed zone", () => {
  test("UTC plus the viewer's time; just UTC when they agree", () => {
    assert.equal(timeLabel(N.endsAt, "Asia/Kolkata"), "14:00 UTC (19:30 your time)");
    assert.equal(timeLabel(N.endsAt, "UTC"), "14:00 UTC");
    assert.equal(timeLabel(N.endsAt, "Europe/London"), "14:00 UTC", "London is on GMT in November");
    assert.equal(timeLabel(N.endsAt, "Not/AZone"), "14:00 UTC");
    assert.equal(backAroundLine(N, "Asia/Kolkata"), "Back around 14:00 UTC (19:30 your time).");
  });
  test("today / tomorrow / a date in the viewer's zone", () => {
    const now = at("2026-11-20T08:00:00Z");
    assert.equal(dayWord("2026-11-20T14:00:00Z", now, "UTC"), "today");
    assert.equal(dayWord("2026-11-21T02:00:00Z", now, "UTC"), "tomorrow");
    assert.equal(dayWord("2026-11-20T20:00:00Z", now, "Asia/Kolkata"), "tomorrow", "01:30 the next day in India");
    assert.equal(dayWord("2026-11-23T14:00:00Z", now, "UTC"), "on Mon 23 Nov");
  });
  test("footnote and refusal toast", () => {
    assert.equal(footnoteLine(N), "Online play, challenges and the coach come back at 14:00 UTC.");
    assert.equal(areasComeBackLabel(["online"]), "Online play and challenges come back");
    assert.equal(areasComeBackLabel(["coach"]), "The coach comes back");
    assert.equal(areasComeBackLabel(["online", "coach", "import"]), "Online play and challenges, the coach and game imports come back");
    assert.equal(refusedToastLine("2026-11-20T14:00:00Z"), "Online play is paused for maintenance. Back around 14:00 UTC.");
    assert.equal(refusedToastLine(null), "Online play is paused for maintenance.");
  });
});

describe("shell banner", () => {
  const scheduled = { ...N, mode: "scheduled" as const };
  test("scheduled shows within 24 h of its start; active always; resolved during the grace", () => {
    assert.equal(noticeBannerKind(scheduled, at("2026-11-19T13:30:00Z")), "scheduled");
    assert.equal(noticeBannerKind(scheduled, at("2026-11-19T13:29:59Z")), null, "more than 24 h ahead");
    assert.equal(noticeBannerKind(scheduled, at("2026-11-20T14:00:00Z")), null, "a scheduled notice past its end");
    assert.equal(noticeBannerKind(N, at("2026-11-20T13:45:00Z")), "active");
    assert.equal(noticeBannerKind({ ...N, mode: "resolved" }, at("2026-11-20T14:05:00Z")), "resolved");
    assert.equal(noticeBannerKind({ ...N, mode: "resolved" }, at("2026-11-20T14:11:00Z")), null);
    assert.equal(noticeBannerKind(null, 0), null);
  });
  test("copy (plan S20) and dismiss keys per id and kind", () => {
    assert.equal(
      noticeBannerText("scheduled", scheduled, at("2026-11-20T08:00:00Z"), "Asia/Kolkata"),
      "Scheduled maintenance today at 13:30 UTC (19:00 your time). Games in progress will resume.",
    );
    assert.equal(noticeBannerText("active", N, at("2026-11-20T13:45:00Z"), "UTC"), "ReplayChess is getting an upgrade. Back around 14:00 UTC.");
    assert.equal(noticeBannerText("active", { ...N, affects: ["online"] }, 0, "UTC"), "Online play is paused for maintenance. Back around 14:00 UTC.");
    assert.equal(noticeBannerText("active", { ...N, affects: ["import"] }, 0, "UTC"), "Game imports are paused for maintenance. Back around 14:00 UTC.");
    assert.equal(noticeBannerText("resolved", N, 0, "UTC"), "Maintenance is over. Everything is back.");
    assert.equal(dismissKey(N, "scheduled"), "rc-notice-dismissed:2026-11-20-db-move:scheduled");
  });
});
