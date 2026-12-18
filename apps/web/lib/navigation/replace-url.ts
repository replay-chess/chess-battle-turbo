// A URL rewrite from a mount effect without breaking Back (fix-r9 item 3; staging A4/c2ef30cd: Back from the Weakness
// Profile to a puzzle session changed the URL but kept rendering the profile).
//
// Next.js patches history.replaceState in the app router's own mount effect, which runs AFTER the effects of the page
// it renders. A page that rewrites its URL in its first effect on a full load therefore calls the browser's own
// replaceState: with a null state the entry loses Next's `__NA` marker, and the app router ignores a popstate to an
// entry without one (its onPopState returns early): Back changes the URL and the page stays. Deferred by a task, the
// call reaches Next's patch, which copies its marker into the entry and moves the router to the new URL (the reason
// these calls pass null at all: a state carrying `__NA` is treated as Next's own and does not sync the router).
export type HistoryLike = Pick<History, "replaceState">;

export function replaceUrlAfterRouter(
  url: string,
  history: HistoryLike = window.history,
  defer: (fn: () => void) => void = (fn) => void setTimeout(fn, 0),
): void {
  defer(() => {
    try {
      history.replaceState(null, "", url);
    } catch {
      // A sandboxed history keeps the URL as it was.
    }
  });
}
