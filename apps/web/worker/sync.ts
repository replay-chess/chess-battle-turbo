// Background Sync (phase-11 plan §7.6 `./sync`; client-data-layer §7.4): the tag `rc-outbox` (registered by the
// (app) layout's AppSwBoot while graded attempts wait offline) wakes the worker when the connection returns; it asks
// every open window to flush its outbox (`{ type: "FLUSH_OUTBOX" }`). The page sends, never the worker: the outbox
// holds the member's session-bound requests and the page owns the session.
import { serviceWorkerScope, type ClientsLike } from "./sw-types";

export const OUTBOX_SYNC_TAG = "rc-outbox";
export const FLUSH_OUTBOX = "FLUSH_OUTBOX";

/** Posts FLUSH_OUTBOX to every window; returns how many were asked. */
export async function askWindowsToFlush(clients: ClientsLike): Promise<number> {
  const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const w of windows) w.postMessage({ type: FLUSH_OUTBOX });
  return windows.length;
}

const scope = serviceWorkerScope();
if (scope) {
  scope.addEventListener("sync", (event) => {
    if (event.tag === OUTBOX_SYNC_TAG) event.waitUntil(askWindowsToFlush(scope.clients));
  });
}
