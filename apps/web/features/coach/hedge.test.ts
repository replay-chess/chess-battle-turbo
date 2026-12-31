// FIX-C round 6: the coach ask is sent again once, with the same body, when no headers came within ASK_HEDGE_MS.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hedgedFetch } from "./useCoachStream";

const ok = (tag: string) => new Response(`data: ${tag}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
const later = <T>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms));

describe("hedgedFetch", () => {
  it("answers in time: one request only", async () => {
    let calls = 0;
    const res = await hedgedFetch(async () => {
      calls += 1;
      return later(5, ok("a"));
    }, 50);
    assert.equal(calls, 1);
    assert.equal(await res.text(), "data: a\n\n");
  });

  it("no headers within the hedge: ONE more request; the first that answers wins, the other is drained (not cancelled)", async () => {
    let calls = 0;
    let drained = false;
    const slow = new Response(
      new ReadableStream({
        pull(c) {
          drained = true;
          c.close();
        },
      }),
      { status: 200 },
    );
    const res = await hedgedFetch(async () => {
      calls += 1;
      return calls === 1 ? later(120, slow) : later(10, ok("b"));
    }, 30);
    assert.equal(calls, 2, "exactly one hedge");
    assert.equal(await res.text(), "data: b\n\n");
    await later(150, null);
    assert.equal(drained, true, "the losing response is read to its end, so its server side is never stopped");
  });

  it("an abort before the hedge rejects at once (no second request)", async () => {
    let calls = 0;
    await assert.rejects(
      hedgedFetch(async () => {
        calls += 1;
        throw new DOMException("aborted", "AbortError");
      }, 50),
    );
    await later(80, null);
    assert.equal(calls, 1);
  });
});
