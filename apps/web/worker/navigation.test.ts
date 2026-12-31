// worker/navigation.ts (staging pass 8-9-11 M2; phase-11 plan §7.6, S19). regression: sw-offline-while-online — a
// navigation whose first fetch rejected answered the /offline page at once, though the browser was online and the
// server answered the same URL in 100 ms. Now: offline → /offline at once; online → two retries (0.5 s, 1.5 s), the
// first answer of any status wins (a 5xx is the server's page, never "You're Offline"); /offline only when all failed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NAV_RETRY_DELAYS_MS, recoverNavigation, type RecoverDeps } from "./navigation";

const req = new Request("https://app.example/contact");
const offlinePage = () => new Response("You’re Offline", { status: 200, headers: { "x-rc-test": "offline" } });
const failure = () => new TypeError("Failed to fetch");

function deps(answers: (Response | Error)[], over: Partial<RecoverDeps> = {}) {
  const waits: number[] = [];
  let fetches = 0;
  const d: RecoverDeps = {
    fetch: async () => {
      const a = answers[fetches++];
      if (!a || a instanceof Error) throw a ?? failure();
      return a;
    },
    online: () => true,
    fallback: async () => offlinePage(),
    delay: async (ms) => void waits.push(ms),
    ...over,
  };
  return { d, waits, fetches: () => fetches };
}

describe("recoverNavigation", () => {
  it("online, a transient failure: the retry's page is the answer", async () => {
    const t = deps([new Response("contact page", { status: 200 })]);
    const res = await recoverNavigation(req, failure(), t.d);
    assert.equal(await res.text(), "contact page");
    assert.deepEqual(t.waits, [500]);
  });

  it("a 5xx on the retry is the server's own answer, not the offline page", async () => {
    const t = deps([new Response("server error page", { status: 503 })]);
    const res = await recoverNavigation(req, failure(), t.d);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("x-rc-test"), null);
  });

  it("online but every try fails: two retries (0.5 s, 1.5 s), then the offline page", async () => {
    const t = deps([failure(), failure()]);
    const res = await recoverNavigation(req, failure(), t.d);
    assert.equal(res.headers.get("x-rc-test"), "offline");
    assert.deepEqual(t.waits, [...NAV_RETRY_DELAYS_MS]);
    assert.equal(t.fetches(), 2);
  });

  it("the browser says offline: the offline page at once, no retry", async () => {
    const t = deps([new Response("never")], { online: () => false });
    const res = await recoverNavigation(req, failure(), t.d);
    assert.equal(res.headers.get("x-rc-test"), "offline");
    assert.deepEqual(t.waits, []);
    assert.equal(t.fetches(), 0);
  });

  it("goes offline between tries: stops retrying", async () => {
    let online = true;
    const t = deps([failure(), new Response("never")], { online: () => online });
    t.d.delay = async () => {
      if (t.fetches() === 1) online = false;
    };
    const res = await recoverNavigation(req, failure(), t.d);
    assert.equal(res.headers.get("x-rc-test"), "offline");
    assert.equal(t.fetches(), 1);
  });

  it("a cancelled navigation (AbortError) is not retried", async () => {
    const t = deps([new Response("never")]);
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    await recoverNavigation(req, abort, t.d);
    assert.equal(t.fetches(), 0);
  });

  it("never rejects: a failing fallback is a 504 like a network error", async () => {
    const t = deps([], { online: () => false, fallback: async () => Promise.reject(new Error("no precache")) });
    const res = await recoverNavigation(req, failure(), t.d);
    assert.equal(res.status, 504);
    assert.equal(res.headers.get("x-rc-sw"), "network-error");
  });
});
