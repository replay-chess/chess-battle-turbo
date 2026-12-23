// fix-r14 item 1: the router's navigation fetch waits for the connection while offline (no fallback full load to the
// browser's "No internet" page); everything else is untouched.
import assert from "node:assert/strict";
import { test } from "node:test";
import { holdingFetch, isRouterNavigationFetch, type FetchLike } from "./rsc-offline-hold";

function net() {
  let online = true;
  let wake: (() => void)[] = [];
  const calls: string[] = [];
  let fail = false;
  const orig: FetchLike = async (input) => {
    calls.push(String(input));
    if (fail || !online) throw new TypeError("Failed to fetch");
    return new Response("ok");
  };
  return {
    calls,
    setFail: (f: boolean) => (fail = f),
    goOffline: () => (online = false),
    goOnline: () => {
      online = true;
      const w = wake;
      wake = [];
      w.forEach((f) => f());
    },
    fetch: holdingFetch(orig, {
      online: () => online,
      whenOnline: () => (online ? Promise.resolve() : new Promise<void>((r) => wake.push(r))),
      settle: () => Promise.resolve(),
    }),
  };
}

const RSC = { headers: { rsc: "1", "next-router-state-tree": "x" } };
const PREFETCH = { headers: { rsc: "1", "next-router-prefetch": "1" } };
const tick = () => new Promise((r) => setTimeout(r, 5));

test("only the router's navigation fetch is held (rsc: 1, not a prefetch)", () => {
  assert.equal(isRouterNavigationFetch("/train?_rsc=1", RSC), true);
  assert.equal(isRouterNavigationFetch("/train?_rsc=1", PREFETCH), false);
  assert.equal(isRouterNavigationFetch("/api/me", { headers: { accept: "application/json" } }), false);
  assert.equal(isRouterNavigationFetch("/api/me"), false);
});

test("offline at the click: the navigation fetch waits and is sent once the browser is online", async () => {
  const n = net();
  n.goOffline();
  let done = false;
  const p = n.fetch("/train/weakness?_rsc=a", RSC).then((r) => {
    done = true;
    return r.text();
  });
  await tick();
  assert.equal(done, false);
  assert.deepEqual(n.calls, [], "nothing sent while offline");
  n.goOnline();
  assert.equal(await p, "ok");
  assert.deepEqual(n.calls, ["/train/weakness?_rsc=a"]);
});

test("the connection lost while in flight: sent again when back online", async () => {
  let tries = 0;
  let online = true;
  let wake: () => void = () => undefined;
  const f = holdingFetch(
    async () => {
      tries++;
      if (tries === 1) {
        online = false; // the request fails and the browser reports offline
        throw new TypeError("Failed to fetch");
      }
      return new Response("second");
    },
    { online: () => online, whenOnline: () => (online ? Promise.resolve() : new Promise<void>((r) => (wake = r))), settle: () => Promise.resolve() },
  );
  const p = f("/x?_rsc=1", RSC);
  await tick();
  assert.equal(tries, 1, "not retried while offline");
  online = true;
  wake();
  assert.equal(await (await p).text(), "second");
  assert.equal(tries, 2);
});

test("a failure while online, a prefetch and an aborted navigation are never held", async () => {
  const n = net();
  n.setFail(true);
  await assert.rejects(n.fetch("/x?_rsc=1", RSC), TypeError, "online failure after every retry: the router's own fallback");
  n.setFail(false);
  n.goOffline();
  await assert.rejects(n.fetch("/x?_rsc=1", PREFETCH), TypeError, "a prefetch fails as before");
  const ac = new AbortController();
  const held = n.fetch("/x?_rsc=1", { ...RSC, signal: ac.signal });
  ac.abort();
  await assert.rejects(held, (e: Error) => e.name === "AbortError");
});

test("a failure while the browser still says online is retried; offline meanwhile, it is held instead", async () => {
  let online = true;
  let tries = 0;
  let wake: () => void = () => undefined;
  const pauses: number[] = [];
  const f = holdingFetch(
    async () => {
      tries++;
      if (tries === 1) throw new TypeError("Failed to fetch"); // dropped while online
      if (tries === 2) {
        online = false; // the browser noticed the outage
        throw new TypeError("Failed to fetch");
      }
      return new Response("landed");
    },
    { online: () => online, whenOnline: () => (online ? Promise.resolve() : new Promise<void>((r) => (wake = r))), settle: async (ms) => void pauses.push(ms) },
  );
  const p = f("/x?_rsc=1", RSC);
  await tick();
  assert.equal(tries, 2);
  online = true;
  wake();
  assert.equal(await (await p).text(), "landed");
  assert.deepEqual(pauses, [500, 1500]);
});

