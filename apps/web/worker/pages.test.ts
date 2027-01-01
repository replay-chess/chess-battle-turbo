// worker/pages.ts (phase-11 plan §12.1 `worker/pages.test.ts`): no user → no cache read or write; NetworkFirst per
// user with one entry per path (`ignoreSearch`); a 503 with x-rc-maintenance is a failure and never stored; redirects
// are never stored; offline with nothing cached → the precached /offline page. Plus worker-kill and ./sync cores.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deleteAllCaches, killServiceWorker } from "../worker-kill/index";
import { isMaintenanceResponse, maintenanceAsFailure } from "./maintenance";
import {
  handlePage,
  isAllowListedNavigation,
  isStorable,
  markSavedCopy,
  NETWORK_TIMEOUT_MS,
  OFFLINE_ALLOW,
  ONLINE_GUARD_MS,
  pageKey,
  SAVED_COPY_ATTR,
  SAVED_COPY_HEADER,
  type PageDeps,
} from "./pages";
import { askWindowsToFlush } from "./sync";
import { FakeCaches } from "./testing/fake-caches";
import { pagesCacheName } from "./user";

const ORIGIN = "https://app.example";
const nav = (path: string) => new Request(`${ORIGIN}${path}`);
const html = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { "content-type": "text/html" }, ...init });
const maintenance = () => new Response("maintenance", { status: 503, headers: { "x-rc-maintenance": "1" } });

function deps(caches: FakeCaches, over: Partial<PageDeps> & { net?: () => Promise<Response> }): PageDeps & { fetched: string[] } {
  const fetched: string[] = [];
  return {
    caches,
    fetched,
    fetch: async (r) => {
      fetched.push(r.url);
      if (!over.net) throw new TypeError("Failed to fetch");
      return over.net();
    },
    user: over.user ?? (async () => "userA"),
    waitUntil: over.waitUntil ?? (() => undefined),
    timeoutMs: over.timeoutMs ?? 4_000,
    delay: over.delay ?? (() => new Promise<void>(() => undefined)), // never times out unless a test says so
    // A network that throws is the browser being offline unless a test says otherwise (./navigation.ts retries only
    // while online); retry waits are instant.
    online: over.online ?? (() => false),
    retryDelay: over.retryDelay ?? (async () => undefined),
    // The hedge never fires unless a test says so (fix-r3).
    hedgeDelay: over.hedgeDelay ?? (() => new Promise<void>(() => undefined)),
  };
}

async function precacheOffline(caches: FakeCaches) {
  await (await caches.open("workbox-precache-v2-https://app.example/")).put(`${ORIGIN}/offline?__WB_REVISION__=abc`, html("You’re Offline"));
}

describe("which navigations are the worker's", () => {
  it("same-origin GET navigations to the allow-list only", () => {
    assert.deepEqual([...OFFLINE_ALLOW], ["/train/bank", "/train/bank/session", "/play"]);
    const r = (url: string, mode: RequestMode = "navigate", method = "GET") => ({ url, mode, method });
    assert.equal(isAllowListedNavigation(r(`${ORIGIN}/train/bank`), ORIGIN), true);
    assert.equal(isAllowListedNavigation(r(`${ORIGIN}/play?tab=bot`), ORIGIN), true);
    assert.equal(isAllowListedNavigation(r(`${ORIGIN}/play/online`), ORIGIN), false);
    assert.equal(isAllowListedNavigation(r(`${ORIGIN}/games`), ORIGIN), false);
    assert.equal(isAllowListedNavigation(r(`${ORIGIN}/train/bank`, "cors"), ORIGIN), false, "an RSC or fetch of the page is not a navigation");
    assert.equal(isAllowListedNavigation(r(`${ORIGIN}/train/bank`, "navigate", "POST"), ORIGIN), false);
    assert.equal(isAllowListedNavigation(r("https://evil.example/train/bank"), ORIGIN), false);
    assert.equal(pageKey(`${ORIGIN}/play?tab=bot#x`), `${ORIGIN}/play`);
  });

  it("stores only a 200 of the very path", () => {
    assert.equal(isStorable(html("ok")), true);
    assert.equal(isStorable(new Response(null, { status: 307, headers: { location: "/sign-in" } })), false);
    assert.equal(isStorable(maintenance()), false);
    const redirected = html("pricing");
    Object.defineProperty(redirected, "redirected", { value: true });
    assert.equal(isStorable(redirected), false);
  });
});

describe("no current user", () => {
  it("is a plain network fetch: nothing read, nothing written", async () => {
    const caches = new FakeCaches();
    await (await caches.open(pagesCacheName("userA"))).put(`${ORIGIN}/train/bank`, html("A's bank"));
    const d = deps(caches, { user: async () => null, net: async () => html("B's bank") });
    const res = await handlePage(nav("/train/bank"), d);
    assert.equal(await res.text(), "B's bank");
    assert.equal((await (await caches.open(pagesCacheName("userA"))).match(`${ORIGIN}/train/bank`))!.status, 200);
    assert.equal((await caches.keys()).filter((k) => k.startsWith("rc-pages")).length, 1, "no cache made for nobody");
  });

  it("offline: the precached /offline page, never another user's copy", async () => {
    const caches = new FakeCaches();
    await precacheOffline(caches);
    await (await caches.open(pagesCacheName("userA"))).put(`${ORIGIN}/train/bank`, html("A's bank"));
    const res = await handlePage(nav("/train/bank"), deps(caches, { user: async () => null }));
    assert.equal(await res.text(), "You’re Offline");
  });
});

// regression: sw-offline-while-online (staging pass 8-9-11 M2): online, one rejected fetch is retried (./navigation.ts)
// before anything says "You're Offline".
describe("a failed fetch while the browser is online", () => {
  it("signed out: the retry's answer, never the offline page", async () => {
    const caches = new FakeCaches();
    await precacheOffline(caches);
    let n = 0;
    const d = deps(caches, { user: async () => null, online: () => true, net: async () => (n++ === 0 ? Promise.reject(new TypeError("reset")) : html("bank")) });
    const res = await handlePage(nav("/train/bank"), d);
    assert.equal(await res.text(), "bank");
    assert.equal(d.fetched.length, 2);
  });

  it("a member with nothing cached: retried, then the offline page only when every try failed", async () => {
    const caches = new FakeCaches();
    await precacheOffline(caches);
    const d = deps(caches, { online: () => true });
    const res = await handlePage(nav("/play"), d);
    assert.equal(await res.text(), "You’re Offline");
    assert.equal(d.fetched.length, 3, "the first try and two retries");
  });
});

describe("NetworkFirst per user", () => {
  it("online: the network answer, stored under the path without its query", async () => {
    const caches = new FakeCaches();
    const res = await handlePage(nav("/play?tab=bot"), deps(caches, { net: async () => html("play v1") }));
    assert.equal(await res.text(), "play v1");
    const stored = await (await caches.open(pagesCacheName("userA"))).match(`${ORIGIN}/play`);
    assert.equal(await stored!.text(), "play v1");
  });

  // regression: sw-webkit-cancel-deadlock (config/pwa/p11.mjs WHOLE_BODY_ON_WEBKIT).
  it("the answer and the stored copy are made from one body in memory, never a clone of the loading response", async () => {
    const caches = new FakeCaches();
    const net = html("<html>fresh</html>", { headers: { "content-type": "text/html", "x-a": "1" } });
    net.clone = () => assert.fail("cloned");
    const res = await handlePage(nav("/play"), deps(caches, { net: async () => net }));
    assert.deepEqual([res.status, res.headers.get("x-a"), await res.text()], [200, "1", "<html>fresh</html>"]);
    const stored = await (await caches.open(pagesCacheName("userA"))).match(`${ORIGIN}/play`);
    assert.equal(await stored!.text(), "<html>fresh</html>");
  });

  it("a page whose body breaks off is a failed fetch: nothing stored, the retry answers", async () => {
    const caches = new FakeCaches();
    let n = 0;
    const broken = () => new Response(new ReadableStream({ start: (c) => c.error(new TypeError("cut")) }), { status: 200 });
    const res = await handlePage(nav("/play"), deps(caches, { online: () => true, net: async () => (n++ === 0 ? broken() : html("whole")) }));
    assert.equal(await res.text(), "whole");
    assert.equal(n, 2);
    assert.equal(await (await caches.open(pagesCacheName("userA"))).match(`${ORIGIN}/play`), undefined);
  });

  it("offline: the cached page, query ignored", async () => {
    const caches = new FakeCaches();
    await (await caches.open(pagesCacheName("userA"))).put(`${ORIGIN}/play`, html("cached play"));
    const res = await handlePage(nav("/play?tab=bot"), deps(caches, {}));
    assert.equal(await res.text(), "cached play");
  });

  it("another user's cache is never read", async () => {
    const caches = new FakeCaches();
    await precacheOffline(caches);
    await (await caches.open(pagesCacheName("userA"))).put(`${ORIGIN}/train/bank`, html("A's bank"));
    const res = await handlePage(nav("/train/bank"), deps(caches, { user: async () => "userB" }));
    assert.equal(await res.text(), "You’re Offline");
  });

  it("browser offline and the network silent past 4 s: the saved copy (marked), still refreshed", async () => {
    const caches = new FakeCaches();
    await (await caches.open(pagesCacheName("userA"))).put(`${ORIGIN}/train/bank`, html("old bank"));
    let release!: (r: Response) => void;
    const slow = new Promise<Response>((r) => (release = r));
    const background: Promise<unknown>[] = [];
    const res = await handlePage(
      nav("/train/bank"),
      deps(caches, { net: () => slow, delay: async () => undefined, waitUntil: (p) => background.push(p) }),
    );
    assert.equal(await res.text(), "old bank");
    assert.ok(res.headers.get(SAVED_COPY_HEADER), "marked as a saved copy");
    assert.equal(background.length, 1);
    release(html("new bank"));
    await Promise.all(background);
    assert.equal(await (await (await caches.open(pagesCacheName("userA"))).match(`${ORIGIN}/train/bank`))!.text(), "new bank");
  });

  // regression: staging 2026-12-04 F3 — a 14-minute-old /play (old rating, no game banner, Find Opponent enabled) was
  // served from rc-pages because the network took more than 4 s while the browser was online.
  it("online: a slow network is waited for (no saved copy at 4 s); the saved copy only after ONLINE_GUARD_MS, marked", async () => {
    const caches = new FakeCaches();
    await (await caches.open(pagesCacheName("userA"))).put(`${ORIGIN}/play`, html("<html lang=en><body>play 14 min ago</body></html>", { headers: { date: "Fri, 04 Dec 2026 02:43:44 GMT", "content-type": "text/html" } }));
    const waits: number[] = [];
    let release!: (r: Response) => void;
    const slow = new Promise<Response>((r) => (release = r));
    // Every timer up to the guard "elapses" at once; the guard itself never does: the network answers first.
    const pending = handlePage(
      nav("/play?tab=online"),
      deps(caches, {
        online: () => true,
        net: () => slow,
        delay: (ms) => (waits.push(ms), ms >= ONLINE_GUARD_MS ? new Promise<void>(() => undefined) : Promise.resolve()),
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    release(html("<html lang=en><body>play now · game in progress</body></html>"));
    const res = await pending;
    assert.equal(await res.text(), "<html lang=en><body>play now · game in progress</body></html>");
    assert.equal(res.headers.get(SAVED_COPY_HEADER), null);
    assert.deepEqual(waits, [ONLINE_GUARD_MS], "online, the only race is against the guard");
    assert.ok(ONLINE_GUARD_MS > NETWORK_TIMEOUT_MS);

    // The guard elapses with no answer at all: the saved copy, marked with when it was saved.
    await (await caches.open(pagesCacheName("userA"))).put(`${ORIGIN}/play`, html("<html lang=en><body>play 14 min ago</body></html>", { headers: { date: "Fri, 04 Dec 2026 02:43:44 GMT", "content-type": "text/html" } }));
    const silent = await handlePage(nav("/play"), deps(caches, { online: () => true, net: () => new Promise<Response>(() => undefined), delay: async () => undefined }));
    assert.equal(silent.headers.get(SAVED_COPY_HEADER), "2026-12-04T02:43:44.000Z");
    assert.match(await silent.text(), new RegExp(`^<html ${SAVED_COPY_ATTR}="2026-12-04T02:43:44.000Z" lang=en>`));
  });

  it("online: a fetch that rejects is retried; the saved copy (marked) only when every try failed", async () => {
    const caches = new FakeCaches();
    await precacheOffline(caches);
    await (await caches.open(pagesCacheName("userA"))).put(`${ORIGIN}/train/bank`, html("<html><body>bank saved</body></html>"));
    let n = 0;
    const ok = deps(caches, { online: () => true, net: async () => (n++ === 0 ? Promise.reject(new TypeError("reset")) : html("bank live")) });
    const res = await handlePage(nav("/train/bank"), ok);
    assert.equal(await res.text(), "bank live", "the retry's answer, not the saved copy");
    assert.equal(ok.fetched.length, 2);
    const dead = deps(caches, { online: () => true });
    const saved = await handlePage(nav("/train/bank"), dead);
    assert.equal(dead.fetched.length, 3, "the first try and two retries");
    assert.equal(saved.headers.get(SAVED_COPY_HEADER), "1");
    assert.equal(await saved.text(), `<html ${SAVED_COPY_ATTR}="1"><body>bank saved</body></html>`);
  });

  it("markSavedCopy keeps the status and headers, drops content-length, and leaves a body without <html> as it is", async () => {
    const marked = await markSavedCopy(html("<!DOCTYPE html><HTML class=x><body>p</body></HTML>", { headers: { "content-type": "text/html", "content-length": "52", date: "bad" } }));
    assert.equal(marked.status, 200);
    assert.equal(marked.headers.get("content-type"), "text/html");
    assert.equal(marked.headers.get("content-length"), null);
    assert.equal(await marked.text(), `<!DOCTYPE html><html ${SAVED_COPY_ATTR}="1" class=x><body>p</body></HTML>`);
    assert.equal(await (await markSavedCopy(html("plain"))).text(), "plain");
  });

  it("a slow network with nothing cached waits for the network", async () => {
    const caches = new FakeCaches();
    const res = await handlePage(nav("/train/bank"), deps(caches, { net: async () => html("bank"), delay: async () => undefined }));
    assert.equal(await res.text(), "bank");
  });

  it("maintenance (503 + x-rc-maintenance) is a failure: the cached page, never overwritten", async () => {
    const caches = new FakeCaches();
    await (await caches.open(pagesCacheName("userA"))).put(`${ORIGIN}/train/bank`, html("bank before maintenance"));
    const res = await handlePage(nav("/train/bank"), deps(caches, { net: async () => maintenance() }));
    assert.equal(await res.text(), "bank before maintenance");
    assert.equal(await (await (await caches.open(pagesCacheName("userA"))).match(`${ORIGIN}/train/bank`))!.text(), "bank before maintenance");
  });

  it("maintenance with nothing cached shows the maintenance page and stores nothing", async () => {
    const caches = new FakeCaches();
    const res = await handlePage(nav("/train/bank"), deps(caches, { net: async () => maintenance() }));
    assert.equal(res.status, 503);
    assert.equal(await (await caches.open(pagesCacheName("userA"))).match(`${ORIGIN}/train/bank`), undefined);
  });

  it("a redirect (signed out, not a member) is passed on and not stored", async () => {
    const caches = new FakeCaches();
    const res = await handlePage(nav("/train/bank"), deps(caches, { net: async () => new Response(null, { status: 307, headers: { location: "/pricing" } }) }));
    assert.equal(res.status, 307);
    assert.equal(await (await caches.open(pagesCacheName("userA"))).match(`${ORIGIN}/train/bank`), undefined);
  });

  it("offline with nothing cached and no precache: a 504 like a network error, never a rejection", async () => {
    const res = await handlePage(nav("/train/bank"), deps(new FakeCaches(), {}));
    assert.equal(res.status, 504);
  });
});

describe("maintenance plugin", () => {
  it("throws on the maintenance answer only", async () => {
    assert.equal(isMaintenanceResponse(maintenance()), true);
    assert.equal(isMaintenanceResponse(new Response("x", { status: 503 })), false);
    await assert.rejects(maintenanceAsFailure.fetchDidSucceed({ response: maintenance() }), /maintenance/);
    const ok = html("ok");
    assert.equal(await maintenanceAsFailure.fetchDidSucceed({ response: ok }), ok);
  });
});

describe("worker-kill and sync", () => {
  it("the kill worker deletes every cache, unregisters, then reloads each window", async () => {
    const caches = new FakeCaches();
    await caches.open("rc-static");
    await caches.open("workbox-precache-v2-x");
    await caches.open(pagesCacheName("userA"));
    const steps: string[] = [];
    await killServiceWorker({
      caches,
      registration: { unregister: async () => (steps.push("unregister"), true) },
      clients: {
        claim: async () => undefined,
        matchAll: async () => [
          { url: `${ORIGIN}/home`, postMessage: () => undefined, navigate: async (u: string) => steps.push(`navigate ${u}`) },
          { url: `${ORIGIN}/about`, postMessage: () => undefined },
        ],
      },
    });
    assert.deepEqual(await caches.keys(), []);
    assert.deepEqual(steps, ["unregister", `navigate ${ORIGIN}/home`]);
    assert.deepEqual(await deleteAllCaches(caches), []);
  });

  it("rc-outbox sync asks every window to flush", async () => {
    const posted: unknown[] = [];
    const n = await askWindowsToFlush({
      claim: async () => undefined,
      matchAll: async () => [1, 2].map(() => ({ url: ORIGIN, postMessage: (m: unknown) => posted.push(m) })),
    });
    assert.equal(n, 2);
    assert.deepEqual(posted, [{ type: "FLUSH_OUTBOX" }, { type: "FLUSH_OUTBOX" }]);
  });
});
