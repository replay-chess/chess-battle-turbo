// Route hairline rule (SPEC 8.2 RouteHairline): show only for a same-origin
// navigation that changes the pathname or the search. Hash-only changes don't count.
export function shouldStartHairline(currentUrl: string, nextUrl: string): boolean {
  try {
    const current = new URL(currentUrl);
    const next = new URL(nextUrl, current);
    if (next.origin !== current.origin) return false;
    return next.pathname !== current.pathname || next.search !== current.search;
  } catch {
    return false;
  }
}

/** Delay before the hairline shows. */
export const HAIRLINE_DELAY_MS = 200;

/**
 * fix-r3 (lost requests; staging 2026-12-04: an in-app move to /train/bank took 4–10 s with the page frozen, a
 * /play/online load never finished): an in-app navigation that has not committed after this long is taken over by a
 * full page load of the same URL. Its request is new (the router's fetch may be the lost one) and goes through the
 * service worker's hedge (worker/navigation.ts). The hairline stays on until then.
 */
export const NAV_WATCHDOG_MS = 8_000;

export type WatchdogAction = { kind: "reload" } | { kind: "assign" | "replace"; href: string } | null;

/**
 * What the watchdog does for a navigation to `target` (`navigationType` from onRouterTransitionStart) that never
 * committed: Back/Forward already moved the address bar (reload it), a replace keeps the history entry, a push adds
 * one. Null for a target that is not a same-origin page (nothing to take over).
 */
export function watchdogAction(currentHref: string, target: string, navigationType: string | undefined): WatchdogAction {
  try {
    const here = new URL(currentHref);
    const next = new URL(target, here);
    if (next.origin !== here.origin) return null;
    if (navigationType === "traverse" || next.href === here.href) return { kind: "reload" };
    return { kind: navigationType === "replace" ? "replace" : "assign", href: next.href };
  } catch {
    return null;
  }
}
