// worker/navigation.ts hedgedNavigationFetch (fix-r3, staging 2026-12-04: `/play?tab=friend` through the worker waited
// 10.8 s for its first byte, `/home` 19.3 s): with fake timers and a first fetch that never answers, the second fetch
// starts at NAV_HEDGE_MS and answers the page; the first answer wins either way; never while offline; at most two.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { hedgedNavigationFetch, hedgeRequest, NAV_HEDGE_MS } from "./navigation";
import { handlePage, type PageDeps } from "./pages";
import { FakeCaches } from "./testing/fake-caches";

const ORIGIN = "https://app.example";
const page = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/html" } });
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

type Call = { request: Request; resolve: (r: Response) => void; reject: (e: unknown) => void };

/** A fetch whose calls are answered by the test (none answers on its own: a lost request). */
function controllableFetch() {
  const calls: Call[] = [];
  const fetch = (request: Request) =>
    new Promise<Response>((resolve, reject) => {
      calls.push({ request, resolve, reject });
      request.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  return { calls, fetch };
}

describe("hedgedNavigationFetch (fake timers)", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  afterEach(() => mock.timers.reset());

  it("a stalled first fetch: the second starts at NAV_HEDGE_MS (no-store) and its answer is the page", async () => {
    const net = controllableFetch();
    const p = hedgedNavigationFetch(new Request(`${ORIGIN}/home`), { fetch: net.fetch, online: () => true });
    await flush();
    assert.equal(net.calls.length, 1);
    mock.timers.tick(NAV_HEDGE_MS - 1);
    await flush();
    assert.equal(net.calls.length, 1, "nothing before the deadline");
    mock.timers.tick(1);
    await flush();
    assert.equal(net.calls.length, 2, "the hedge started");
    assert.equal(net.calls[1]!.request.url, `${ORIGIN}/home`);
    assert.equal(net.calls[1]!.request.cache, "no-store");
    net.calls[1]!.resolve(page("second"));
    assert.equal(await (await p).text(), "second");
    // The first fetch's late answer is dropped (its body cancelled), never a second page.
    net.calls[0]!.resolve(page("late"));
    await flush();
  });

  it("a first fetch that answers before the deadline: one fetch only", async () => {
    const net = controllableFetch();
    const p = hedgedNavigationFetch(new Request(`${ORIGIN}/home`), { fetch: net.fetch, online: () => true });
    await flush();
    net.calls[0]!.resolve(page("first"));
    assert.equal(await (await p).text(), "first");
    mock.timers.tick(NAV_HEDGE_MS * 2);
    await flush();
    assert.equal(net.calls.length, 1);
  });

  it("the first fetch answering after the hedge started still wins, and the second is aborted", async () => {
    const net = controllableFetch();
    const p = hedgedNavigationFetch(new Request(`${ORIGIN}/play`), { fetch: net.fetch, online: () => true });
    await flush();
    mock.timers.tick(NAV_HEDGE_MS);
    await flush();
    assert.equal(net.calls.length, 2);
    net.calls[0]!.resolve(page("first"));
    assert.equal(await (await p).text(), "first");
    assert.equal(net.calls[1]!.request.signal.aborted, true);
  });

  it("offline: no hedge (the fetch fails at once there and ./navigation.ts takes over)", async () => {
    const net = controllableFetch();
    void hedgedNavigationFetch(new Request(`${ORIGIN}/home`), { fetch: net.fetch, online: () => false });
    await flush();
    mock.timers.tick(NAV_HEDGE_MS * 3);
    await flush();
    assert.equal(net.calls.length, 1);
  });

  it("a first fetch that rejects before the deadline rejects (today's retries apply); both failing rejects", async () => {
    const net = controllableFetch();
    const p = hedgedNavigationFetch(new Request(`${ORIGIN}/home`), { fetch: net.fetch, online: () => true });
    await flush();
    net.calls[0]!.reject(new TypeError("Failed to fetch"));
    await assert.rejects(p, TypeError);
    mock.timers.tick(NAV_HEDGE_MS);
    await flush();
    assert.equal(net.calls.length, 1, "no hedge after a settled failure");

    const net2 = controllableFetch();
    const q = hedgedNavigationFetch(new Request(`${ORIGIN}/home`), { fetch: net2.fetch, online: () => true });
    await flush();
    mock.timers.tick(NAV_HEDGE_MS);
    await flush();
    net2.calls[1]!.reject(new TypeError("second failed"));
    await flush();
    let settled = false;
    q.then(
      () => (settled = true),
      () => (settled = true),
    );
    await flush();
    assert.equal(settled, false, "one failure while the other is pending waits for it");
    net2.calls[0]!.reject(new TypeError("first failed"));
    await assert.rejects(q, TypeError);
    assert.equal(net2.calls.length, 2, "never a third fetch");
  });

  it("hedgeRequest keeps the URL, method and credentials, uncached", () => {
    const r = hedgeRequest(new Request(`${ORIGIN}/play?tab=friend`, { credentials: "include" }), new AbortController().signal);
    assert.equal(r.url, `${ORIGIN}/play?tab=friend`);
    assert.equal(r.method, "GET");
    assert.equal(r.credentials, "include");
    assert.equal(r.cache, "no-store");
  });
});

describe("member pages (./pages.ts) use the hedge (fake timers)", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  afterEach(() => mock.timers.reset());

  it("a stalled /play: the hedged fetch answers before the 12 s saved-copy rule", async () => {
    const caches = new FakeCaches();
    const net = controllableFetch();
    const deps: PageDeps = {
      caches,
      fetch: net.fetch,
      user: async () => "userA",
      waitUntil: () => undefined,
      online: () => true,
    };
    const p = handlePage(new Request(`${ORIGIN}/play?tab=friend`), deps);
    for (let i = 0; i < 4; i++) await flush();
    assert.equal(net.calls.length, 1);
    mock.timers.tick(NAV_HEDGE_MS);
    for (let i = 0; i < 4; i++) await flush();
    assert.equal(net.calls.length, 2);
    net.calls[1]!.resolve(page("<html><body>fresh</body></html>"));
    const res = await p;
    assert.equal(await res.text(), "<html><body>fresh</body></html>");
    assert.equal(res.headers.get("x-rc-saved-copy"), null, "the network's page, not a saved copy");
  });
});
