import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { flushCrumb } from "./breadcrumbs";

describe("Learn outbox breadcrumbs (§10.2, FIX-2)", () => {
  it("a sent or beaconed flush leaves an info crumb with counts only", () => {
    assert.deepEqual(flushCrumb("lessonEvents", { status: "sent", sent: 3, pending: 0 }), {
      category: "learn.outbox",
      level: "info",
      message: "lessonEvents flush sent",
      data: { sent: 3, pending: 0 },
    });
    assert.equal(flushCrumb("openingDrills", { status: "beacon", sent: 0, pending: 1 })?.level, "info");
  });
  it("a retry, paywall or unauthorized flush is a warning", () => {
    for (const status of ["retry", "paywall", "unauthorized"] as const) {
      const c = flushCrumb("openingDrills", { status, sent: 0, pending: 2 });
      assert.equal(c?.level, "warning", status);
      assert.equal(c?.message, `openingDrills flush ${status}`);
    }
  });
  it("nothing for an empty queue or a flush another tab holds", () => {
    assert.equal(flushCrumb("lessonEvents", { status: "empty", sent: 0, pending: 0 }), null);
    assert.equal(flushCrumb("lessonEvents", { status: "busy", sent: 0, pending: -1 }), null);
  });
});
