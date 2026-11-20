// The emergency service worker (phase-11 plan §7.6, §14.3; runbook docs/runbooks/rollback.md §"Service worker").
//
// A build with SW_KILL_SWITCH=1 compiles this entry instead of worker/index.ts (config/pwa/p11.mjs) and registers no
// route and no precache. Browsers fetch /sw.js with `Cache-Control: no-cache` on their next navigation, see a new
// worker and install it; it then:
//   install  → skipWaiting() (takes over at once, whatever the old worker was doing);
//   activate → deletes every cache, unregisters itself, and reloads every window it controls (client.navigate(url):
//              the tabs the old worker controlled, which moved to it), so each loads its next document straight from
//              the network with no service worker at all. It claims no other page (clientsClaim off): a page that
//              registers it afresh is not controlled and is not reloaded, so the kill build can never loop.
// Afterwards: fix forward and deploy without the flag; the next registration installs the fixed worker.
import { serviceWorkerScope, type CachesLike, type ClientsLike } from "../worker/sw-types";

/** Deletes every Cache Storage cache; returns the names. */
export async function deleteAllCaches(caches: CachesLike): Promise<string[]> {
  const names = await caches.keys();
  await Promise.all(names.map((n) => caches.delete(n)));
  return names;
}

/** The activate step: caches, registration, then a reload of each window. Never rejects. */
export async function killServiceWorker(scope: {
  caches: CachesLike;
  clients: ClientsLike;
  registration: { unregister(): Promise<boolean> };
}): Promise<void> {
  await deleteAllCaches(scope.caches).catch(() => []);
  await scope.registration.unregister().catch(() => false);
  // Controlled windows only (includeUncontrolled false): see the header.
  const windows = await scope.clients.matchAll({ type: "window" }).catch(() => []);
  await Promise.all(windows.map((w) => (w.navigate ? w.navigate(w.url).catch(() => undefined) : undefined)));
}

const scope = serviceWorkerScope();
if (scope) {
  scope.addEventListener("install", (event) => {
    event.waitUntil(scope.skipWaiting());
  });
  scope.addEventListener("activate", (event) => {
    event.waitUntil(killServiceWorker(scope));
  });
}
