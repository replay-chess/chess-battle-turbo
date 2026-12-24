// lib/consent/client.ts (phase-11 plan §5.1, §5.2 S21): PUT retries twice (1 s, 4 s) on network errors, 5xx and 429,
// not on other 4xx; an offline choice waits in storage and is sent on `online`; GET returns the stored document or
// null on none, errors and the 1.5 s timeout.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PENDING_KEY,
  consentOfResponse,
  fetchStoredConsent,
  flushPendingConsent,
  putConsent,
  type ClientDeps,
  type ConsentPutBody,
} from "./client";

const BODY: ConsentPutBody = { v: 1, analytics: true, replay: false, marketing: false, method: "save", source: "banner", anonId: "AbCdEfGhIjKlMnOp" };
const DOC = { v: 1, analytics: true, replay: false, marketing: false, at: "2026-11-19T10:00:00.000Z", source: "banner" };

function deps(responses: (number | "net")[], opts: { online?: boolean } = {}) {
  const store = new Map<string, string>();
  const slept: number[] = [];
  const onlineCbs: (() => void)[] = [];
  const crumbs: string[] = [];
  const requests: RequestInit[] = [];
  let i = 0;
  const d: ClientDeps = {
    fetch: (async (_url: string, init: RequestInit) => {
      requests.push(init);
      const r = responses[Math.min(i++, responses.length - 1)]!;
      if (r === "net") throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ data: { consent: r === 200 ? DOC : null } }), { status: r });
    }) as never,
    sleep: async (ms) => void slept.push(ms),
    online: () => opts.online ?? true,
    storage: () => ({
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    }),
    onOnline: (fn) => void onlineCbs.push(fn),
    breadcrumb: (m) => void crumbs.push(m),
  };
  return { d, store, slept, onlineCbs, crumbs, requests, calls: () => i };
}

describe("putConsent", () => {
  it("200: one call, same-origin JSON PUT, returns the stored document", async () => {
    const h = deps([200]);
    assert.deepEqual(await putConsent(BODY, h.d), DOC);
    assert.equal(h.calls(), 1);
    assert.equal(h.requests[0]!.method, "PUT");
    assert.equal(h.requests[0]!.credentials, "same-origin");
    assert.deepEqual(JSON.parse(String(h.requests[0]!.body)), BODY);
  });

  it("network error, 503, then 200: two retries after 1 s and 4 s", async () => {
    const h = deps(["net", 503, 200]);
    assert.deepEqual(await putConsent(BODY, h.d), DOC);
    assert.equal(h.calls(), 3);
    assert.deepEqual(h.slept, [1_000, 4_000]);
  });

  it("429 is retried; 400 is not", async () => {
    const a = deps([429, 200]);
    assert.deepEqual(await putConsent(BODY, a.d), DOC);
    const b = deps([400, 200]);
    assert.equal(await putConsent(BODY, b.d), null);
    assert.equal(b.calls(), 1);
    assert.equal(b.store.has(PENDING_KEY), false);
    assert.equal(b.crumbs.length, 1);
  });

  it("network down for all three attempts: the body waits and is sent on `online`", async () => {
    const h = deps(["net", "net", "net", 200]);
    assert.equal(await putConsent(BODY, h.d), null);
    assert.equal(h.calls(), 3);
    assert.ok(h.store.has(PENDING_KEY));
    assert.equal(h.onlineCbs.length, 1);
    h.onlineCbs[0]!();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(h.calls(), 4);
    assert.equal(h.store.has(PENDING_KEY), false);
  });

  it("offline: nothing is fetched now; the choice is queued", async () => {
    const h = deps([200], { online: false });
    assert.equal(await putConsent(BODY, h.d), null);
    assert.equal(h.calls(), 0);
    assert.deepEqual(JSON.parse(h.store.get(PENDING_KEY)!), BODY);
  });

  it("flushPendingConsent: sends a queued body once; ignores junk", async () => {
    const h = deps([200]);
    h.store.set(PENDING_KEY, JSON.stringify(BODY));
    assert.equal(await flushPendingConsent(h.d), true);
    assert.equal(await flushPendingConsent(h.d), false);
    assert.equal(h.calls(), 1);
    h.store.set(PENDING_KEY, "{not json");
    assert.equal(await flushPendingConsent(h.d), false);
    assert.equal(h.store.has(PENDING_KEY), false);
  });
});

describe("fetchStoredConsent", () => {
  it("returns the stored document, or null for none / errors", async () => {
    assert.deepEqual(await fetchStoredConsent(deps([200]).d), DOC);
    assert.equal(await fetchStoredConsent(deps([204]).d), null);
    assert.equal(await fetchStoredConsent(deps([500]).d), null);
    assert.equal(await fetchStoredConsent(deps(["net"]).d), null);
  });

  it("gives up after the timeout (the bar is never held longer)", async () => {
    const never = { fetch: (() => new Promise(() => undefined)) as never };
    const t0 = Date.now();
    assert.equal(await fetchStoredConsent(never, 30), null);
    assert.ok(Date.now() - t0 < 1_000);
  });

  it("consentOfResponse rejects anything that is not a v1 document", () => {
    assert.equal(consentOfResponse({ data: { consent: { ...DOC, v: 2 } } }), null);
    assert.equal(consentOfResponse({ data: { consent: { ...DOC, source: "x" } } }), null);
    assert.equal(consentOfResponse(null), null);
    assert.deepEqual(consentOfResponse({ data: { consent: DOC } }), DOC);
    // A choice made in an iOS or Android app counts on the web too: the bar must not ask again.
    const app = { ...DOC, source: "app" };
    assert.deepEqual(consentOfResponse({ data: { consent: app } }), app);
  });
});
