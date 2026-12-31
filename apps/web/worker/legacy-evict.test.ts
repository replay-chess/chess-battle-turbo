// worker/legacy-evict.ts (phase-13 plan §12.1 row legacy-evict, §4 S5, D13), with fake `caches`, `self` and `clients`:
// with any legacy cache: skipWaiting during install, all 18 names deleted on activate, clients.claim(), one
// LEGACY_EVICTED message per window; without legacy caches: no skipWaiting (P11's deferral preserved); unknown names
// untouched; the SW_KILL_SWITCH build path is not affected.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { pwaOptions, pwaV3Options } from "../config/pwa/p11.mjs";
import {
  LEGACY_CACHE_NAMES,
  LEGACY_EVICTED,
  LEGACY_MARKER_NAMES,
  LEGACY_NOTE_CACHE,
  LEGACY_NOTE_URL,
  SHARED_CACHE_NAMES,
  isLegacyEvictedNote,
} from "../lib/launch/legacy-sw";
import { activateLegacyEviction, evictLegacyCaches, hasLegacyCaches, installLegacyEvict } from "./legacy-evict";
import type { CacheLike, ExtendableEventLike, ServiceWorkerScopeLike } from "./sw-types";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OWN = ["rc-engine-v18", "next-static", "rc-nav", "rc-public", "rc-pages:u:abc", "workbox-precache-v2-https://www.playchess.tech/"];

function fakeScope(initial: readonly string[], windows = ["/about", "/game/g1"]) {
  const store = new Map<string, Map<string, string>>(initial.map((n) => [n, new Map([["/x", "y"]])]));
  const log = { skipWaiting: 0, claim: 0, messages: [] as Array<{ url: string; data: unknown }>, deleted: [] as string[] };
  const handlers = new Map<string, (e: ExtendableEventLike) => void>();
  const cacheOf = (name: string): CacheLike => {
    const m = store.get(name)!;
    return {
      match: async () => undefined,
      put: async (req, res) => void m.set(String(req), await res.text()),
      delete: async (req) => m.delete(String(req)),
    };
  };
  const scope = {
    location: { origin: "https://www.playchess.tech" },
    caches: {
      keys: async () => [...store.keys()],
      open: async (name: string) => {
        if (!store.has(name)) store.set(name, new Map());
        return cacheOf(name);
      },
      delete: async (name: string) => {
        log.deleted.push(name);
        return store.delete(name);
      },
      match: async () => undefined,
    },
    clients: {
      matchAll: async () => windows.map((p) => ({ url: `https://www.playchess.tech${p}`, postMessage: (data: unknown) => log.messages.push({ url: p, data }) })),
      claim: async () => void log.claim++,
    },
    registration: { unregister: async () => true },
    skipWaiting: async () => void log.skipWaiting++,
    fetch: async () => new Response(null),
    addEventListener: (type: string, fn: (e: ExtendableEventLike) => void) => void handlers.set(type, fn),
  } as unknown as ServiceWorkerScopeLike;
  const fire = async (type: "install" | "activate") => {
    const waits: Promise<unknown>[] = [];
    handlers.get(type)!({ waitUntil: (p) => void waits.push(p) });
    await Promise.all(waits);
  };
  return { scope, store, log, fire };
}

describe("legacy cache names", () => {
  it("the 18 names of the live sw.js (facts table)", () => {
    assert.equal(LEGACY_CACHE_NAMES.length, 18);
    assert.equal(new Set(LEGACY_CACHE_NAMES).size, 18);
  });

  it("SHARED_CACHE_NAMES are exactly the legacy names the new worker (on and off builds) also uses", () => {
    const names = (opts: { workboxOptions: { runtimeCaching: Array<{ options?: { cacheName?: string } }> } }) =>
      opts.workboxOptions.runtimeCaching.map((r) => r.options?.cacheName).filter((n): n is string => Boolean(n));
    const own = new Set([
      ...names(pwaV3Options({ NEXT_PUBLIC_PWA_V3: "on", NEXT_PUBLIC_PUBLIC_V3: "on" })),
      ...names(pwaOptions({ NEXT_PUBLIC_PWA_V3: "off" })),
    ]);
    const legacy: readonly string[] = LEGACY_CACHE_NAMES;
    assert.deepEqual([...SHARED_CACHE_NAMES].sort(), legacy.filter((n) => own.has(n)).sort());
    assert.ok(!own.has(LEGACY_NOTE_CACHE), "the note cache is never a route cache");
    assert.equal(LEGACY_MARKER_NAMES.length, 15);
  });
});

describe("install", () => {
  it("with any legacy cache: skipWaiting during install", async () => {
    for (const name of LEGACY_MARKER_NAMES) {
      const f = fakeScope([...OWN, name]);
      installLegacyEvict(f.scope);
      await f.fire("install");
      assert.equal(f.log.skipWaiting, 1, name);
    }
  });

  it("without legacy caches (a P11 browser, or only the shared names): no skipWaiting, P11's deferral holds", async () => {
    for (const initial of [[], OWN, [...OWN, ...SHARED_CACHE_NAMES]]) {
      const f = fakeScope(initial);
      installLegacyEvict(f.scope);
      await f.fire("install");
      assert.equal(f.log.skipWaiting, 0, initial.join(","));
    }
  });

  it("a Cache Storage that throws counts as no legacy caches", async () => {
    assert.equal(await hasLegacyCaches({ keys: () => Promise.reject(new Error("SecurityError")) }), false);
  });
});

describe("activate", () => {
  it("deletes all 18, leaves unknown and own caches, claims, notes and posts one LEGACY_EVICTED per window", async () => {
    const f = fakeScope([...LEGACY_CACHE_NAMES, ...OWN, "some-other-app-cache"]);
    installLegacyEvict(f.scope);
    await f.fire("install");
    await f.fire("activate");
    assert.deepEqual([...f.log.deleted].sort(), [...LEGACY_CACHE_NAMES].sort());
    for (const n of [...OWN, "some-other-app-cache"]) assert.ok(f.store.has(n), `${n} untouched`);
    assert.equal(f.log.claim, 1);
    assert.deepEqual(
      f.log.messages.map((m) => m.url),
      ["/about", "/game/g1"],
    );
    for (const m of f.log.messages) assert.deepEqual(m.data, { type: LEGACY_EVICTED, deleted: 18 });
    const note = JSON.parse(f.store.get(LEGACY_NOTE_CACHE)!.get(LEGACY_NOTE_URL)!);
    assert.equal(isLegacyEvictedNote(note), true);
    assert.equal(note.deleted, 18);
  });

  it("counts only the caches that existed", async () => {
    const f = fakeScope(["pages", "apis", "next-image", "rc-public"]);
    const note = await activateLegacyEviction(f.scope);
    assert.deepEqual(note, { type: LEGACY_EVICTED, deleted: 3 });
    assert.ok(f.store.has("rc-public"));
  });

  it("nothing legacy: no deletion, no claim, no message, no note", async () => {
    const f = fakeScope([...OWN, ...SHARED_CACHE_NAMES]);
    installLegacyEvict(f.scope);
    await f.fire("activate");
    assert.deepEqual(f.log.deleted, []);
    assert.equal(f.log.claim, 0);
    assert.deepEqual(f.log.messages, []);
    assert.equal(f.store.has(LEGACY_NOTE_CACHE), false);
  });

  it("a failing delete is not counted", async () => {
    const n = await evictLegacyCaches({
      keys: async () => ["pages", "apis"],
      delete: async (name) => (name === "pages" ? Promise.reject(new Error("x")) : true),
    });
    assert.equal(n, 1);
  });
});

describe("the message", () => {
  it("parses only the exact shape", () => {
    assert.equal(isLegacyEvictedNote({ type: LEGACY_EVICTED, deleted: 0 }), true);
    for (const bad of [null, "LEGACY_EVICTED", { type: LEGACY_EVICTED }, { type: LEGACY_EVICTED, deleted: -1 }, { type: LEGACY_EVICTED, deleted: 19 }, { type: "SKIP_WAITING", deleted: 1 }]) {
      assert.equal(isLegacyEvictedNote(bad), false, JSON.stringify(bad));
    }
  });
});

describe("wiring", () => {
  it("the worker entry imports it; the kill build compiles worker-kill/, which does not", () => {
    assert.match(readFileSync(path.join(WEB, "worker/index.ts"), "utf8"), /^import "\.\/legacy-evict";$/m);
    assert.equal(pwaV3Options({ NEXT_PUBLIC_PWA_V3: "on", SW_KILL_SWITCH: "1" }).customWorkerSrc, "worker-kill");
    assert.equal(pwaV3Options({ NEXT_PUBLIC_PWA_V3: "on" }).customWorkerSrc, "worker");
    assert.doesNotMatch(readFileSync(path.join(WEB, "worker-kill/index.ts"), "utf8"), /legacy-evict|LEGACY_/);
  });

  it("inert unless the switch is on: the listeners are installed only behind LAUNCH_EDGE", () => {
    const src = readFileSync(path.join(WEB, "worker/legacy-evict.ts"), "utf8");
    assert.match(src, /const scope = LAUNCH_EDGE \? serviceWorkerScope\(\) : null;\nif \(scope\) installLegacyEvict\(scope\);/);
  });
});
