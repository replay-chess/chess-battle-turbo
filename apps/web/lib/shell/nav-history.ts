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

let installed = false;

/** Listens for `rc:navigation-start` once per page load. */
export function installNavHistory(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("rc:navigation-start", (e) => {
    const detail = (e as CustomEvent<{ navigationType?: NavigationType }>).detail;
    if (detail?.navigationType) recordNavigation(detail.navigationType);
    // The event fires before the URL changes: this is still the page being left.
    previous = window.location.pathname;
  });
}

installNavHistory();
