// AD-1 (phase-13 plan §4 S4): the admin feed lines of P13's audit rows, in P12's "HH:MM · System · …" format. The meta
// shapes are the ones the writers produce (the worker's BACKUP handler: jobs/backup.ts; restore-drill.sh through
// audit-note.ts; verify-counts.ts and open.ts).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activityTime, formatDuration, formatMegabytes, LAUNCH_ACTIVITY_ACTIONS, launchActivityBody, launchActivityText } from "./activity";

const AT = new Date("2026-12-16T21:00:41Z");
const row = (action: string, meta: Record<string, unknown> = {}, category = "SYSTEM") => ({ category, action, at: AT, meta });

describe("launchActivityText (AD-1)", () => {
  it("the plan's five lines", () => {
    assert.equal(
      launchActivityText(row("launch.data_migrated", { users: 104, games: 378, openings: 3641 })),
      "21:00 · System · Production data migrated · 104 users · 378 games · 3,641 openings",
    );
    assert.equal(launchActivityText(row("launch.opened")), "21:00 · System · New app opened to everyone");
    assert.equal(
      launchActivityText(row("backup.completed", { key: "neon/production/daily/2026-12-16.dump.age", plainBytes: 18_200_000, durationMs: 41_200, suspectShrink: false, manual: false })),
      "21:00 · System · Nightly backup OK · 18.2 MB · 41 s",
    );
    assert.equal(
      launchActivityText(row("backup.failed", { stage: "upload", attempt: 2, maxAttempts: 4, retriesLeft: 2, terminal: false })),
      "21:00 · System · Nightly backup failed · retry 2 of 3",
    );
    assert.equal(launchActivityText(row("backup.restore_drill", { ok: true, tables: 52 })), "21:00 · System · Restore drill passed · 52 tables match");
  });

  it("the other states: first retry, no retries left, manual, shrunk, failed drill", () => {
    assert.equal(launchActivityBody(row("backup.failed", { attempt: 1, retriesLeft: 3 })), "Nightly backup failed · retry 1 of 3");
    assert.equal(launchActivityBody(row("backup.failed", { attempt: 4, retriesLeft: 0, terminal: true })), "Nightly backup failed · no retries left");
    assert.equal(launchActivityBody(row("backup.completed", { plainBytes: 512_000, durationMs: 3_000, manual: true })), "Manual backup OK · 0.5 MB · 3 s");
    assert.equal(
      launchActivityBody(row("backup.completed", { plainBytes: 9_000_000, durationMs: 125_000, suspectShrink: true })),
      "Nightly backup OK · 9 MB · 2 min 5 s · smaller than the last",
    );
    assert.equal(launchActivityBody(row("backup.restore_drill", { ok: false, tables: 52, tablesDiffer: 3 })), "Restore drill failed · 3 tables differ");
  });

  it("missing or malformed meta drops that part, never throws", () => {
    assert.equal(launchActivityBody(row("backup.completed", {})), "Nightly backup OK");
    assert.equal(launchActivityBody({ category: "SYSTEM", action: "backup.completed", at: AT, meta: null }), "Nightly backup OK");
    assert.equal(launchActivityBody(row("backup.failed", { attempt: "x" })), "Nightly backup failed");
    assert.equal(launchActivityBody(row("launch.data_migrated", { users: "104", games: -1 })), "Production data migrated · 104 users");
  });

  it("null for rows it does not own: other actions, other categories", () => {
    assert.equal(launchActivityText(row("account.purged")), null);
    assert.equal(launchActivityText(row("backup.completed", {}, "ACCOUNT")), null);
    assert.equal(LAUNCH_ACTIVITY_ACTIONS.length, 9);
    assert.equal(launchActivityBody(row("launch.window_started")), "Launch window started");
    assert.equal(launchActivityBody(row("launch.rollback")), "Launch rolled back");
  });

  it("time in the viewer's zone, 24-hour", () => {
    assert.equal(activityTime(AT), "21:00");
    assert.equal(activityTime(AT, "Asia/Kolkata"), "02:30");
    assert.equal(launchActivityText(row("launch.opened"), { timeZone: "Asia/Kolkata" }), "02:30 · System · New app opened to everyone");
    assert.equal(activityTime("2026-12-16T09:05:00Z"), "09:05");
  });

  it("units", () => {
    assert.equal(formatMegabytes(18_249_999), "18.2 MB");
    assert.equal(formatMegabytes(250_400_000), "250 MB");
    assert.equal(formatDuration(41_499), "41 s");
    assert.equal(formatDuration(60_000), "1 min");
  });
});
