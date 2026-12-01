// Tells the service worker who the current user is (phase-11 plan §5.1 "SW user", §7.6 `./user`; owner WP-E).
//
// `postSwUser(ref | null)` posts `{ type: "SET_USER", ref }` to the controlling worker and to a waiting/installing
// one (a worker that takes over later must not inherit a stale user: it reads the same stored user, so one post to
// the active worker is enough, but the waiting one may be what controls the next page). Callers: the `(app)` layout's
// AppSwBoot (the viewer's ref on every boot), every auth page (`null` on mount and after `setActive`), and
// `signOutEverywhere()` (`null`, with `postSwPurge()`). The worker keys its per-user page cache `rc-pages:u:<ref>` on
// it (worker/user.ts). No-op on the server, without service workers, or on builds without NEXT_PUBLIC_PWA_V3 (today's
// worker has no per-user cache and ignores messages).
import { PWA_V3 } from "@/lib/p11/switches";

/** The worker message (worker/user.ts reads the same shape). */
export type SwUserMessage = { type: "SET_USER"; ref: string | null };

function post(message: SwUserMessage | { type: "PURGE_USER" }): void {
  if (!PWA_V3 || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    navigator.serviceWorker.controller?.postMessage(message);
    void navigator.serviceWorker.getRegistration("/").then(
      (reg) => {
        for (const w of [reg?.active, reg?.waiting, reg?.installing]) {
          if (w && w !== navigator.serviceWorker.controller) w.postMessage(message);
        }
      },
      () => undefined,
    );
  } catch {
    // A worker that is being replaced can refuse a message; the next boot posts again.
  }
}

export function postSwUser(ref: string | null): void {
  post({ type: "SET_USER", ref });
}

/** Sign-out: every user's cached pages go (worker/purge.ts). */
export function postSwPurge(): void {
  post({ type: "PURGE_USER" });
}
