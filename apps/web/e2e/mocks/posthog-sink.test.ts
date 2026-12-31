import assert from "node:assert/strict";
import { test } from "node:test";
import { eventTime, extractEvents } from "./posthog-sink";

test("regression: sink-late-flush (FIX-1): events are dated by their capture time, else by arrival", () => {
  const [a, b] = extractEvents({
    batch: [
      { event: "x", distinct_id: "u", properties: {}, timestamp: "2026-11-19T10:00:00.000Z" },
      { event: "y", distinct_id: "u", properties: {} },
    ],
  });
  assert.equal(a!.capturedAt, Date.parse("2026-11-19T10:00:00.000Z"));
  assert.equal(b!.capturedAt, null);
  assert.equal(eventTime({ capturedAt: 5, receivedAt: 9 }), 5, "a late flush keeps its capture time");
  assert.equal(eventTime({ capturedAt: null, receivedAt: 9 }), 9);
});
