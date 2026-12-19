// Legacy service-worker eviction (phase-13 plan §4 S5, §7.6 row worker, D13; owner P13-G). Every returning browser of
// the pre-launch site runs its Workbox worker (`skipWaiting` + `clientsClaim`) with 18 runtime caches full of the old
// build's pages, RSC payloads and API answers. When this worker installs in such a browser it takes over at once
// (`skipWaiting`, which P11's update rule would otherwise defer), and on activate it deletes the 18 legacy caches, claims
// the open windows, leaves a note in Cache Storage and posts `LEGACY_EVICTED` to every window; the page reloads once
// unless it is a board page (components/launch/, lib/storage/migrate.ts).
//
// A browser without legacy caches sees nothing of this: no skipWaiting, no claim, no message (P11's deferral holds).
// Names the new worker uses itself (SHARED_CACHE_NAMES) never mark a browser as legacy. Inert unless the build inlined
// NEXT_PUBLIC_LAUNCH_EDGE=on. The SW_KILL_SWITCH build compiles worker-kill/ instead of this folder, so it is unaffected.
import { LEGACY_CACHE_NAMES, LEGACY_EVICTED, LEGACY_MARKER_NAMES, LEGACY_NOTE_CACHE, LEGACY_NOTE_URL, type LegacyEvictedNote } from "../lib/launch/legacy-sw";
import { LAUNCH_EDGE } from "../lib/launch/switch";
import { serviceWorkerScope, type CachesLike, type ClientsLike, type ServiceWorkerScopeLike } from "./sw-types";

/** Whether Cache Storage holds a cache only the legacy worker creates. */
export async function hasLegacyCaches(caches: Pick<CachesLike, "keys">): Promise<boolean> {
  try {
    const names = await caches.keys();
    return names.some((n) => LEGACY_MARKER_NAMES.includes(n));
  } catch {
    return false;
  }
}

/** Deletes every legacy cache that exists; resolves the number deleted. */
export async function evictLegacyCaches(caches: Pick<CachesLike, "keys" | "delete">): Promise<number> {
  const names = new Set(await caches.keys());
  const legacy: readonly string[] = LEGACY_CACHE_NAMES;
  const results = await Promise.all(legacy.filter((n) => names.has(n)).map((n) => caches.delete(n).catch(() => false)));
  return results.filter(Boolean).length;
}

/** The activate step: evict, note, claim, tell every window. Resolves the note (null when there was nothing legacy). */
export async function activateLegacyEviction(scope: { caches: CachesLike; clients: ClientsLike }): Promise<LegacyEvictedNote | null> {
  if (!(await hasLegacyCaches(scope.caches))) return null;
  const note: LegacyEvictedNote = { type: LEGACY_EVICTED, deleted: await evictLegacyCaches(scope.caches) };
  try {
    const cache = await scope.caches.open(LEGACY_NOTE_CACHE);
    await cache.put(LEGACY_NOTE_URL, new Response(JSON.stringify(note), { headers: { "content-type": "application/json" } }));
  } catch {
    // The message below still reaches a listening page.
  }
  await scope.clients.claim().catch(() => undefined);
  const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true }).catch(() => []);
  for (const w of windows) w.postMessage(note);
  return note;
}

/** Installs the two listeners (exported for the unit test's fake scope). */
export function installLegacyEvict(scope: ServiceWorkerScopeLike): void {
  scope.addEventListener("install", (event) => {
    event.waitUntil(hasLegacyCaches(scope.caches).then((legacy) => (legacy ? scope.skipWaiting() : undefined)));
  });
  scope.addEventListener("activate", (event) => {
    event.waitUntil(activateLegacyEviction(scope).catch(() => null));
  });
}

const scope = LAUNCH_EDGE ? serviceWorkerScope() : null;
if (scope) installLegacyEvict(scope);
