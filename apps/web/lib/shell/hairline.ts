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

export type NavWatchdogDeps = {
  set(fn: () => void, ms: number): number;
  clear(id: number): void;
  /** The route the page shows now (`pathname?search`). */
  route(): string;
  act(action: NonNullable<WatchdogAction>): void;
};

/**
 * The watchdog of one pending in-app navigation. fix-r11 item 1 (staging 380c3cda: from a puzzle session, the sidebar's
 * Weakness Profile, Back, Forward, Back: the browser stayed on /train/weakness): the timer outlived the navigation it
 * guarded. The profile committed, the member went Back to the session within the 8 s, and the timer, finding the
 * session's route again, took it for a navigation that never committed and loaded the profile over the session's history
 * entry (location.assign). Now any route change after the start ends the watch: the navigation committed, or another one
 * (Back/Forward, a later click) superseded it. Only a route that never moved still gets the full load.
 */
export function createNavWatchdog(deps: NavWatchdogDeps) {
  let pending: { from: string; id: number } | null = null;
  const cancel = () => {
    if (pending) deps.clear(pending.id);
    pending = null;
  };
  return {
    start(from: string, startedAt: string, url: string, navigationType: string | undefined): void {
      cancel();
      const id = deps.set(() => {
        pending = null;
        if (deps.route() !== from) return;
        const action = watchdogAction(startedAt, url, navigationType);
        if (action) deps.act(action);
      }, NAV_WATCHDOG_MS);
      pending = { from, id };
    },
    routeChanged(route: string): void {
      if (pending && route !== pending.from) cancel();
    },
    cancel,
    get pending(): boolean {
      return pending !== null;
    },
  };
}
