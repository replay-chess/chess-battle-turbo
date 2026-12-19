// The in-app navigation watch, from the first moment of the page (fix-r13, the lost-navigation regression).
//
// Phase 12's merge (17545705) made the shell hydrate later than its nav links become clickable: RouteHairline's listener
// for `rc:navigation-start` registered only once its Suspense boundary hydrated, so a navigation started before that
// (the first click after a load) had neither the hairline nor the fix-r3 watchdog, and a lost router request left the
// page on the old route for good (lost-requests.spec "an in-app move whose router request is lost…"). The watch now
// lives here, installed by instrumentation-client.ts before the app hydrates:
//   - every `rc:navigation-start` for a real route change is remembered (`pendingNavigation`, subscribers told), and the
//     watchdog is armed (lib/shell/hairline.ts createNavWatchdog, NAV_WATCHDOG_MS);
//   - any route change ends it (history pushState/replaceState, popstate): the navigation committed, or Back/Forward
//     superseded it (the fix-r11 rule: a finished navigation is never reloaded after Back);
//   - RouteHairline only draws: it reads the pending navigation on mount and on every change.
import { createNavWatchdog, shouldStartHairline, type WatchdogAction } from "./hairline";

export type PendingNavigation = { url: string; navigationType?: string; from: string; at: number };

export type NavWatchEnv = {
  route(): string;
  href(): string;
  now(): number;
  set(fn: () => void, ms: number): number;
  clear(id: number): void;
  act(action: NonNullable<WatchdogAction>): void;
};

/** The watch (exported for the unit test; the page uses the one `installNavWatch` makes). */
export function createNavWatch(env: NavWatchEnv) {
  let pending: PendingNavigation | null = null;
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((l) => l());
  const watchdog = createNavWatchdog({
    set: env.set,
    clear: env.clear,
    route: env.route,
    act: (a) => {
      pending = null;
      env.act(a);
    },
  });
  let route = env.route();
  return {
    start(url: string, navigationType?: string): void {
      if (!shouldStartHairline(env.href(), url)) return;
      route = env.route();
      pending = { url, navigationType, from: route, at: env.now() };
      watchdog.start(route, env.href(), url, navigationType);
      tell();
    },
    /** A route change (history write or traversal): whatever was pending has committed or was superseded. */
    routeChanged(): void {
      const now = env.route();
      if (now === route) return;
      route = now;
      watchdog.routeChanged(now);
      if (pending && pending.from !== now) {
        pending = null;
        tell();
      }
    },
    pending: (): PendingNavigation | null => pending,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type NavWatch = ReturnType<typeof createNavWatch>;

// One watch per page even if this module were evaluated twice (two chunks): it lives on the window.
type WithWatch = Window & { __rcNavWatch?: NavWatch };
let watch: NavWatch | null = null;

const routeOfLocation = () => `${window.location.pathname}?${window.location.search.replace(/^\?/, "")}`;

/** Installs the page's watch once (instrumentation-client.ts imports this module before the app hydrates). */
export function installNavWatch(): NavWatch | null {
  if (watch || typeof window === "undefined") return watch;
  const existing = (window as WithWatch).__rcNavWatch;
  if (existing) {
    watch = existing;
    return watch;
  }
  const w = createNavWatch({
    route: routeOfLocation,
    href: () => window.location.href,
    now: () => Date.now(),
    set: (fn, ms) => window.setTimeout(fn, ms),
    clear: (id) => window.clearTimeout(id),
    act: (action) => {
      if (action.kind === "reload") window.location.reload();
      else if (action.kind === "replace") window.location.replace(action.href);
      else window.location.assign(action.href);
    },
  });
  watch = w;
  (window as WithWatch).__rcNavWatch = w;
  window.addEventListener("rc:navigation-start", (e) => {
    const detail = (e as CustomEvent<{ url?: string; navigationType?: string }>).detail;
    if (detail?.url) w.start(detail.url, detail.navigationType);
  });
  window.addEventListener("popstate", () => w.routeChanged());
  // Next.js commits a navigation with history.pushState/replaceState (its own patch wraps these later, so its calls
  // come through here); a URL rewrite (replaceState) is a route change too.
  for (const k of ["pushState", "replaceState"] as const) {
    const orig = window.history[k].bind(window.history);
    window.history[k] = function (data: unknown, unused: string, url?: string | URL | null) {
      const out = orig(data, unused, url);
      w.routeChanged();
      return out;
    } as History[typeof k];
  }
  return w;
}

/** The page's watch (null on the server). */
export function navWatch(): NavWatch | null {
  return watch ?? installNavWatch();
}

installNavWatch();
