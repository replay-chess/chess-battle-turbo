// The update prompt's Refresh (phase-11 plan §7.6 `./update`, §8.8, D13): the waiting worker activates when a page
// posts `{ type: "SKIP_WAITING" }` (lib/pwa/useUpdate.ts), never on its own (`skipWaiting: false` in
// config/pwa/p11.mjs), so a deploy never swaps the worker under a live game.
import { isWorkerMessage, serviceWorkerScope } from "./sw-types";

/** True when the message asks the waiting worker to take over. */
export function wantsSkipWaiting(data: unknown): boolean {
  return isWorkerMessage(data) && data.type === "SKIP_WAITING";
}

const scope = serviceWorkerScope();
if (scope) {
  scope.addEventListener("message", (event) => {
    if (wantsSkipWaiting(event.data)) event.waitUntil(scope.skipWaiting());
  });
}
