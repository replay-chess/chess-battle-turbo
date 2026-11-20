// lib/offline/useOnline.ts's store (phase-11 plan §8.9): the browser events and probes drive the reducer, the probe
// reads /api/health's envelope, "checking" lasts at least 1.4 s after an offline period, and a network error while
// online triggers the captive-portal probe.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHECKING_MIN_MS } from "./onlineReducer";
import { createOnlineStore, probeHealth, type OnlineEnv } from "./useOnline";

function fakeEnv(online: boolean) {
  let now = 0;
  let onOnline = () => {};
  let onOffline = () => {};
  const waits: number[] = [];
  let probeResult = true;
  const env: OnlineEnv = {
    now: () => now,
    navigatorOnline: () => online,
    probe: async () => probeResult,
    setInterval: () => 1,
    clearInterval: () => {},
    wait: async (ms) => {
      waits.push(ms);
      now += ms;
    },
    listen: (a, b) => {
      onOnline = a;
      onOffline = b;
      return () => {};
    },
  };
  return {
    env,
    waits,
    advance: (ms: number) => (now += ms),
    goOffline: () => ((online = false), onOffline()),
    goOnline: () => ((online = true), onOnline()),
    setProbe: (ok: boolean) => (probeResult = ok),
  };
}

const flush = () => new Promise((r) => setImmediate(r));

describe("online store", () => {
  it("offline event, then online + a good probe → back_online after ≥ 1.4 s of checking", async () => {
    const f = fakeEnv(true);
    const store = createOnlineStore(f.env);
    const seen: string[] = [];
    store.subscribe(() => seen.push(store.getState().status));
    f.goOffline();
    assert.equal(store.getState().status, "offline");
    f.goOnline();
    await flush();
    await flush();
    assert.deepEqual(seen, ["offline", "checking", "back_online"]);
    assert.deepEqual(f.waits, [CHECKING_MIN_MS]);
  });

  it("a failed probe keeps it offline", async () => {
    const f = fakeEnv(false);
    const store = createOnlineStore(f.env);
    store.subscribe(() => {});
    f.setProbe(false);
    await store.probe();
    assert.equal(store.getState().status, "offline");
  });

  it("a network error while online probes without the checking delay; two failures = captive portal", async () => {
    const f = fakeEnv(true);
    const store = createOnlineStore(f.env);
    store.subscribe(() => {});
    f.setProbe(false);
    store.reportNetworkError();
    await flush();
    assert.equal(store.getState().status, "online");
    store.reportNetworkError();
    await flush();
    assert.equal(store.getState().status, "offline");
    assert.deepEqual(f.waits, []);
  });

  it("probeHealth reads the envelope and never throws", async () => {
    const ok = (async () => new Response(JSON.stringify({ data: { ok: true } }), { status: 200 })) as unknown as typeof fetch;
    const portal = (async () => new Response("<html>login</html>", { status: 200 })) as unknown as typeof fetch;
    const down = (async () => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch;
    assert.equal(await probeHealth(ok), true);
    assert.equal(await probeHealth(portal), false);
    assert.equal(await probeHealth(down), false);
  });
});
