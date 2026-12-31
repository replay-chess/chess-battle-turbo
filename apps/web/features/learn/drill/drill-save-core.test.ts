// The member drill save's pure parts (phase-08 plan §4 S11 P8b states): the body, the failure classes, the states and
// their copy, and the queue hint scan.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reviewQueueLine } from "@repo/chess-training/opening/due-label";
import {
  classifyDrillFailure,
  drillSaveBody,
  hintedDrillRefs,
  memberSavedLine,
  saveLine,
  saveStateName,
  stateAfterFailure,
  type DrillSaveState,
} from "./drill-save-core";

const NOW = new Date("2026-11-12T19:00:00.000Z");

describe("drillSaveBody", () => {
  it("rounds and clamps the counts to LRN-3's bounds and stamps the device clock", () => {
    assert.deepEqual(drillSaveBody({ mistakes: 2, hintsUsed: 1, timeMs: 41_234.6 }, "id-1", NOW), {
      clientAttemptId: "id-1",
      mistakes: 2,
      hintsUsed: 1,
      timeMs: 41_235,
      reviewedAt: "2026-11-12T19:00:00.000Z",
    });
    const wild = drillSaveBody({ mistakes: 99, hintsUsed: -3, timeMs: Number.POSITIVE_INFINITY }, "id-2", NOW);
    assert.equal(wild.mistakes, 50);
    assert.equal(wild.hintsUsed, 0);
    assert.equal(wild.timeMs, 0);
  });
});

describe("classifyDrillFailure", () => {
  const cases: [unknown, string][] = [
    [{ status: 0, code: "offline" }, "offline"],
    [{ status: 0, code: "network" }, "offline"],
    [{ status: 0, code: "timeout" }, "retry"],
    [{ status: 402, code: "subscription_required" }, "paywall"],
    [{ status: 401, code: "unauthorized" }, "unauthorized"],
    [{ status: 404, code: "not_found" }, "off"],
    [{ status: 409, code: "conflict" }, "drop"],
    [{ status: 400, code: "validation_failed" }, "drop"],
    [{ status: 429, code: "rate_limited" }, "retry"],
    [{ status: 503, code: "unavailable" }, "retry"],
    [new Error("boom"), "retry"],
  ];
  for (const [err, want] of cases) {
    it(`${JSON.stringify(err) || String(err)} → ${want}`, () => assert.equal(classifyDrillFailure(err), want));
  }
});

describe("save states", () => {
  it("a failure leads to the plan's state: queued when the run waits in the outbox", () => {
    assert.deepEqual(stateAfterFailure("offline", true), { kind: "queued" });
    assert.deepEqual(stateAfterFailure("offline", false), { kind: "save_failed" });
    assert.deepEqual(stateAfterFailure("retry", false), { kind: "save_failed" });
    assert.deepEqual(stateAfterFailure("paywall", false), { kind: "denied", reason: "paywall" });
    assert.deepEqual(stateAfterFailure("unauthorized", true), { kind: "denied", reason: "unauthorized" });
    assert.deepEqual(stateAfterFailure("off", false), { kind: "local" });
    assert.deepEqual(stateAfterFailure("drop", false), { kind: "save_failed" });
  });

  it("names and copy follow S11", () => {
    const rows: [DrillSaveState, string, string][] = [
      [{ kind: "saving" }, "complete_saving", "Line complete."],
      [{ kind: "complete_member", dueLabel: "Fri 08:00" }, "complete_member", "Line complete. In your review queue · Fri 08:00."],
      [{ kind: "save_failed" }, "complete_save_failed", "Line complete. We couldn't save it to your queue."],
      [{ kind: "queued" }, "complete_save_failed", "Line complete. Saved on this device. It goes to your review queue when you're back online."],
      [{ kind: "local" }, "complete_local", "Line complete."],
      [{ kind: "denied", reason: "paywall" }, "complete_none", "Line complete. Start your free trial to get this line back tomorrow."],
    ];
    for (const [state, name, line] of rows) {
      assert.equal(saveStateName(state), name);
      assert.equal(saveLine(state), line);
    }
  });

  it("the member line is TRN's reviewQueueLine, word for word", () => {
    for (const label of ["Tomorrow 08:00", "Sat 08:00", "Nov 26"]) assert.equal(memberSavedLine(label), reviewQueueLine(label));
  });
});

describe("hintedDrillRefs", () => {
  it("finds the members whose drill queue the localStorage hint marks as waiting", () => {
    const store: Record<string, string> = {
      "rc.outbox.cmref0000000000000000000a.openingDrills": "2",
      "rc.outbox.cmref0000000000000000000b.openingDrills": "0",
      "rc.outbox.cmref0000000000000000000c": "3",
      "rc.outbox.cmref0000000000000000000d.lessonEvents": "4",
      "other.key": "1",
    };
    assert.deepEqual(
      hintedDrillRefs(Object.keys(store), (k) => store[k] ?? null),
      ["cmref0000000000000000000a"],
    );
  });
});
