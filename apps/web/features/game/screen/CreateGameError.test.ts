// fix-r11 item 3: the words of a refused Rematch / Restart (the 429 row itself is RetryCountdown's).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "@/lib/api/errors";
import { createErrorLine, createErrorToast } from "./CreateGameError";

test("a 429 names the wait; other refusals say what to do", () => {
  assert.equal(createErrorToast(new ApiError({ status: 429, code: "rate_limited", retryAfterSec: 200 })), "Too many requests. Try again in 3:20.");
  assert.match(createErrorLine(new ApiError({ status: 0, code: "offline" })), /offline/);
  assert.match(createErrorLine(new ApiError({ status: 0, code: "timeout" })), /longer than usual/);
  assert.match(createErrorLine(new ApiError({ status: 409, code: "conflict", details: { reason: "already_in_game" } })), /game in progress/);
  assert.equal(createErrorLine(new ApiError({ status: 503, code: "unavailable" })), "The new game didn't start. Try again.");
  assert.equal(createErrorLine(new Error("x")), "The new game didn't start. Try again.");
});
