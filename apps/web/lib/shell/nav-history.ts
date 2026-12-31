// In-app navigation counter (SPEC 8.2): +1 on a push, -1 (not below 0) on a
// traverse, reset by a full page load (the module re-evaluates). TopBar's Back
// uses router.back() only when there is in-app history to go back to.
// instrumentation-client.ts imports this module so it counts from the first load.

export type NavigationType = "push" | "replace" | "traverse";

let count = 0;

export function recordNavigation(type: NavigationType): void {
  if (type === "push") count += 1;
  else if (type === "traverse") count = Math.max(0, count - 1);
}

export function inAppNavCount(): number {
  return count;
}

// fix-r29: the path of the page a client-side navigation left. `document.referrer` only knows how the DOCUMENT was
// reached, so after a soft navigation (landing CTA → /how-we-grade) it is empty or names another site, and
// `how_we_grade_viewed.from` said "deeplink". Null until the first in-app navigation of this page load.
let previous: string | null = null;

export function previousInAppPath(): string | null {
  return previous;
}

/** Test seam. */
export function setPreviousInAppPathForTests(path: string | null): void {
  previous = path;
}

// fix-r29: when this PAGE started, on the `performance.now()` clock: 0 for the document's own load, the start of the
// last client-side navigation after that. `performance.now()` alone counts from the document's load, so a timing
// taken on a page reached by a soft navigation included all the time spent on earlier pages
// (`game_board_ready.ms_to_board` was 20–230 s).
let pageStartedAt = 0;

export function pageNavigationStart(): number {
  return pageStartedAt;
}

/** `at` (a `performance.now()` reading) as whole ms since this page's navigation started; never negative. */
export function msSincePageStart(at: number, start: number = pageStartedAt): number {
  return Math.max(0, Math.round(at - start));
}

/** Whether a navigation to `url` leaves the page at `currentPath` (an unknown target counts as a new page). */
export function isNewPage(url: string | undefined, currentPath: string): boolean {
  if (!url) return true;
  try {
    return new URL(url, "https://x.invalid").pathname !== currentPath;
  } catch {
    return true;
  }
}

/** Test seam. */
export function setPageNavigationStartForTests(at: number): void {
  pageStartedAt = at;
}

let installed = false;

/** Listens for `rc:navigation-start` once per page load. */
export function installNavHistory(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("rc:navigation-start", (e) => {
    const detail = (e as CustomEvent<{ navigationType?: NavigationType; url?: string }>).detail;
    if (detail?.navigationType) recordNavigation(detail.navigationType);
    // The event fires before the URL changes: this is still the page being left.
    previous = window.location.pathname;
    // A navigation that stays on the same path (a tab or a filter in the query) is not a new page.
    if (isNewPage(detail?.url, window.location.pathname)) pageStartedAt = performance.now();
  });
}

installNavHistory();
