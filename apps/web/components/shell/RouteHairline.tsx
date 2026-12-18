"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { createNavWatchdog, HAIRLINE_DELAY_MS, shouldStartHairline } from "@/lib/shell/hairline";

/**
 * Route hairline (V3Skeletons). Shows 200ms after `rc:navigation-start` for a
 * real route change and hides when the pathname or search changes. A navigation
 * that commits within 200ms never shows it. fix-r3: one that has not committed
 * after NAV_WATCHDOG_MS is taken over by a full page load of its URL (a lost
 * router request otherwise left the page frozen for good); the hairline stays on
 * until then.
 */
function Hairline() {
  const pathname = usePathname();
  const search = useSearchParams();
  const routeKey = `${pathname}?${search?.toString() ?? ""}`;
  // The route the hairline was started for; it shows only while that route is still current.
  const [startedFor, setStartedFor] = useState<string | null>(null);
  const routeRef = useRef(routeKey);
  const [watchdog] = useState(() =>
    createNavWatchdog({
      set: (fn, ms) => window.setTimeout(fn, ms),
      clear: (id) => window.clearTimeout(id),
      route: () => routeRef.current,
      act: (action) => {
        if (action.kind === "reload") window.location.reload();
        else if (action.kind === "replace") window.location.replace(action.href);
        else window.location.assign(action.href);
      },
    }),
  );

  useEffect(() => {
    routeRef.current = routeKey;
    // fix-r11 item 1: a route change ends the watch (the navigation committed, or Back/Forward superseded it).
    watchdog.routeChanged(routeKey);
  }, [routeKey, watchdog]);

  useEffect(() => {
    let delay = 0;
    const onStart = (e: Event) => {
      const detail = (e as CustomEvent<{ url?: string; navigationType?: string }>).detail;
      const url = detail?.url;
      if (!url || !shouldStartHairline(window.location.href, url)) return;
      const from = routeRef.current;
      window.clearTimeout(delay);
      delay = window.setTimeout(() => setStartedFor(from), HAIRLINE_DELAY_MS);
      watchdog.start(from, window.location.href, url, detail?.navigationType);
    };
    window.addEventListener("rc:navigation-start", onStart);
    return () => {
      window.removeEventListener("rc:navigation-start", onStart);
      window.clearTimeout(delay);
      watchdog.cancel();
    };
  }, [watchdog]);

  if (startedFor === null || startedFor !== routeKey) return null;
  return (
    <div
      aria-hidden="true"
      data-testid="route-hairline"
      className="fixed top-[var(--safe-top)] right-0 left-[var(--rc-nav-w,0px)] z-50 h-0.5 animate-rc-hair bg-cb-accent tabbar:top-[calc(var(--safe-top)+var(--rc-top-bar))] motion-reduce:w-[70%] motion-reduce:animate-none"
    />
  );
}

export function RouteHairline() {
  return (
    <Suspense fallback={null}>
      <Hairline />
    </Suspense>
  );
}
