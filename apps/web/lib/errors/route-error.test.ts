// lib/errors/route-error.ts (phase-11 plan §4 S17/S18): event ids, the Try-again bookkeeping (failed_again within
// 10 s), templates and referrers for telemetry, the report's Sentry-then-API order, the global error's loop guard.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { errorsClientEvents } from "@repo/analytics";
import { FEEDBACK_MESSAGE_MAX } from "@repo/contracts/http/feedback";
import { feedbackEndpoints } from "@repo/contracts/http/registry/feedback";
import {
  FAILED_AGAIN_MS,
  FEEDBACK_PATH,
  REPORT_MESSAGE_MAX,
  GE_WINDOW_MS,
  RETRY_AT_KEY,
  consumeRetry,
  markRetry,
  newEventId,
  noteGlobalErrorMount,
  referrerHostOf,
  retryOutcomeAfter,
  routeTemplateOf,
  sendErrorReport,
  shortEventId,
} from "./route-error";

function memory() {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}
const T = 1_800_000_000_000;

describe("constants", () => {
  it("match the feedback contract", () => {
    assert.equal(REPORT_MESSAGE_MAX, FEEDBACK_MESSAGE_MAX);
    assert.equal(FEEDBACK_PATH, feedbackEndpoints.create.path);
  });
});

describe("event ids", () => {
  it("32 lowercase hex from a UUID; the short form is 12", () => {
    const id = newEventId(() => "7F3C2A91-E04B-4C2D-9A1B-0123456789AB");
    assert.equal(id, "7f3c2a91e04b4c2d9a1b0123456789ab");
    assert.match(newEventId(), /^[0-9a-f]{32}$/);
    assert.equal(shortEventId(id), "7f3c2a91e04b");
  });
});

describe("Try again", () => {
  it("a mount within 10 s of a retry is failed_again; the marker is consumed", () => {
    const s = memory();
    assert.deepEqual(consumeRetry(s, T), { failedAgain: false, attempt: 0 });
    assert.equal(markRetry(s, T), 1);
    assert.deepEqual(consumeRetry(s, T + 2_000), { failedAgain: true, attempt: 1 });
    assert.deepEqual(consumeRetry(s, T + 2_500), { failedAgain: false, attempt: 1 }, "consumed");
    assert.equal(markRetry(s, T + 3_000), 2);
    assert.equal(consumeRetry(s, T + 3_000 + FAILED_AGAIN_MS).failedAgain, false, "too late: a new error");
  });

  it("the outcome: the stamp still there means the boundary never came back", () => {
    const s = memory();
    markRetry(s, T);
    assert.equal(retryOutcomeAfter(s, T), "succeeded");
    consumeRetry(s, T + 1);
    assert.equal(retryOutcomeAfter(s, T), "failed");
    assert.equal(s.m.has(RETRY_AT_KEY), false);
  });

  it("without storage nothing throws", () => {
    assert.deepEqual(consumeRetry(null, T), { failedAgain: false, attempt: 0 });
    assert.equal(markRetry(null, T), 1);
  });
});

describe("telemetry helpers", () => {
  const template = errorsClientEvents.error_500_viewed.shape.route_template;
  it("route templates hide refs and names (P1's rule, FIX-1) and always match the event schema", () => {
    for (const [path, want] of [
      ["/game/cm3x9q2k10001abcdefghij", "/game/[id]"],
      ["/review/cm3x9q2k10001abcdefghij", "/review/[id]"],
      ["/train/bank", "/train/bank"],
      ["/", "/"],
      ["/legends/garry-kasparov", "/legends/[id]"],
      ["/u/jane_doe_smith", "/u/[id]"],
      ["/weird path/ü", "/[id]/[id]"],
    ] as const) {
      assert.equal(routeTemplateOf(path), want, path);
      assert.equal(template.safeParse(routeTemplateOf(path)).success, true, path);
    }
  });

  it("referrer hosts: direct, internal or the host", () => {
    const schema = errorsClientEvents.error_404_viewed.shape.referrer_host;
    for (const [ref, want] of [
      ["", "direct"],
      ["https://replay-chess-dev.vercel.app/play", "internal"],
      ["https://www.google.com/search?q=x", "www.google.com"],
      ["not a url", "direct"],
    ] as const) {
      const got = referrerHostOf(ref, "replay-chess-dev.vercel.app");
      assert.equal(got, want);
      assert.equal(schema.safeParse(got).success, true);
    }
  });
});

describe("sendErrorReport", () => {
  const input = { eventId: "7f3c2a91e04b4c2d9a1b0123456789ab", message: "I opened my last review", path: "/review/x" };
  it("Sentry when the SDK takes it; the API is not called", async () => {
    const posts: unknown[] = [];
    const via = await sendErrorReport(input, { sentry: () => true, post: async (i) => (posts.push(i), { ok: true, status: 204 }) });
    assert.equal(via, "sentry");
    assert.equal(posts.length, 0);
  });

  it("the API otherwise; a failed POST rejects (the form stays)", async () => {
    const posts: unknown[] = [];
    assert.equal(await sendErrorReport(input, { sentry: () => false, post: async (i) => (posts.push(i), { ok: true, status: 204 }) }), "api");
    assert.deepEqual(posts, [input]);
    await assert.rejects(sendErrorReport(input, { sentry: () => false, post: async () => ({ ok: false, status: 429 }) }), /feedback 429/);
  });
});

describe("global error loop guard", () => {
  it("the third mount within a minute asks to clear caches; the window restarts after a minute", () => {
    const s = memory();
    assert.equal(noteGlobalErrorMount(s, T), false);
    assert.equal(noteGlobalErrorMount(s, T + 1_000), false);
    assert.equal(noteGlobalErrorMount(s, T + 2_000), true);
    assert.equal(noteGlobalErrorMount(s, T + GE_WINDOW_MS + 1), false);
  });

  it("a malformed counter starts over", () => {
    const s = memory();
    s.setItem("rc.ge.count", "{oops");
    assert.equal(noteGlobalErrorMount(s, T), false);
  });
});
