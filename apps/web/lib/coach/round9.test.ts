// Round 9 item J (run 8: Stop then Try again → 429 coach-burst): an attempt stopped before any text gives its burst hit
// back. The refund is one UPDATE per key of the bucket, never below 0, only inside a live window.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { refundRateLimit } from "@/lib/rate-limit-db";
import { coachBurstRateLimit } from "./limits.server";

describe("refundRateLimit (round 9 item J)", () => {
  it("gives one hit back to the member's coach-burst window, never below zero", async () => {
    const calls: { sql: string; key: string }[] = [];
    await refundRateLimit(coachBurstRateLimit({}), { clerkUserId: "user_abc", ip: null }, { exec: async (sql, key) => calls.push({ sql, key }) });
    assert.equal(calls.length, 1);
    assert.match(calls[0]!.sql, /UPDATE "rate_limit_buckets" SET "count" = GREATEST\("count" - 1, 0\) WHERE "key" = \$1 AND "resetAt" > \(now\(\) AT TIME ZONE 'UTC'\)/);
    assert.match(calls[0]!.key, /coach-burst/);
    assert.match(calls[0]!.key, /user_abc/);
  });
  it("an error is ignored (best effort)", async () => {
    await refundRateLimit(coachBurstRateLimit({}), { clerkUserId: "user_abc", ip: null }, { exec: async () => Promise.reject(new Error("db down")) });
  });
});
