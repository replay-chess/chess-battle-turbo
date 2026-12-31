// Sign-out (phase-11 plan §7.6 `./purge`, §5.4): `{ type: "PURGE_USER" }` from signOutEverywhere() deletes every
// `rc-pages:u:*` cache and the stored user (./user.ts), so the next person on a shared device finds no member page.
import { isWorkerMessage, serviceWorkerScope } from "./sw-types";
import { purgeUsers } from "./user";

export function wantsPurge(data: unknown): boolean {
  return isWorkerMessage(data) && data.type === "PURGE_USER";
}

const scope = serviceWorkerScope();
if (scope) {
  scope.addEventListener("message", (event) => {
    if (wantsPurge(event.data)) event.waitUntil(purgeUsers(scope.caches, scope.location.origin).catch(() => undefined));
  });
}
