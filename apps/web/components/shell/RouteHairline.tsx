"use client";

import { Suspense, useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { HAIRLINE_DELAY_MS } from "@/lib/shell/hairline";
import { navWatch } from "@/lib/shell/nav-watch";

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

  // fix-r13: the navigation and its watchdog are watched from the first moment of the page (lib/shell/nav-watch.ts,
  // installed by instrumentation-client.ts); this component only draws. A navigation started before it hydrated (the
  // first click after a load) is picked up on mount.
  useEffect(() => {
    const w = navWatch();
    if (!w) return;
    let delay = 0;
    const sync = () => {
      window.clearTimeout(delay);
      const p = w.pending();
      if (!p) {
        setStartedFor(null);
        return;
      }
      delay = window.setTimeout(() => setStartedFor(p.from), Math.max(0, p.at + HAIRLINE_DELAY_MS - Date.now()));
    };
    sync();
    const off = w.subscribe(sync);
    return () => {
      off();
      window.clearTimeout(delay);
    };
  }, []);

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
