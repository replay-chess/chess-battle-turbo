// A URL rewrite from a mount effect without breaking Back (fix-r9 item 3; staging A4/c2ef30cd: Back from the Weakness
// Profile to a puzzle session changed the URL but kept rendering the profile).
//
// Next.js patches history.replaceState in the app router's own mount effect, which runs AFTER the effects of the page
// it renders. A page that rewrites its URL in its first effect on a full load therefore calls the browser's own
// replaceState: with a null state the entry loses Next's `__NA` marker, and the app router ignores a popstate to an
// entry without one (its onPopState returns early): Back changes the URL and the page stays. Deferred by a task, the
// call reaches Next's patch, which copies its marker into the entry and moves the router to the new URL (the reason
// these calls pass null at all: a state carrying `__NA` is treated as Next's own and does not sync the router).
//
// fix-r30: never while an in-app navigation is on its way. The call above reaches Next's patch, which syncs the router
// with a restore action, and the router drops a pending navigation for a restore (app-router-instance: "navigations
// take priority over any pending actions", the restore being the newer one). A link clicked in the first moments of a
// page (before its deferred mount rewrite ran), or just before a later rewrite (the compare screen writes `?ply` as
// the narration advances), was lost: the click did nothing and the page stayed (learn-lights-up L8 "Another Position",
// CI run 53001453692; reproduced with a slowed CPU: click at 768 ms, the mount rewrite at 815 ms). The page is being
// left, so its own URL no longer needs the rewrite; the watch (lib/shell/nav-watch.ts) knows a navigation is pending
// from the router's own `onRouterTransitionStart`.
import { navWatch } from "@/lib/shell/nav-watch";

export type HistoryLike = Pick<History, "replaceState">;

/** Whether an in-app navigation has started and not yet committed (false on the server and in unit tests). */
function navigationPending(): boolean {
  return navWatch()?.pending() != null;
}

export function replaceUrlAfterRouter(
  url: string,
  history: HistoryLike = window.history,
  defer: (fn: () => void) => void = (fn) => void setTimeout(fn, 0),
  leaving: () => boolean = navigationPending,
): void {
  defer(() => {
    if (leaving()) return;
    try {
      history.replaceState(null, "", url);
    } catch {
      // A sandboxed history keeps the URL as it was.
    }
  });
}
