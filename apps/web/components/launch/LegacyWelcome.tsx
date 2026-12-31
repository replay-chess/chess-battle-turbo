"use client";

// Mount point of the returning-legacy-browser clean-up (phase-13 plan §4 S5; owner P13-G), one line in the root layout.
// Renders nothing. On a NEXT_PUBLIC_LAUNCH_EDGE build it loads ./legacy-welcome-run (storage clean-up, the reload after
// the worker's eviction, the welcome toast, `system_legacy_migrated`) after hydration, as its own chunk, so no route's
// first load grows; on any other build it does nothing.
import { useEffect } from "react";
import { LAUNCH_EDGE } from "@/lib/launch/switch";

export function LegacyWelcome() {
  useEffect(() => {
    if (!LAUNCH_EDGE) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    void import("./legacy-welcome-run")
      .then((m) => {
        if (!cancelled) stop = m.startLegacyWelcome();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);
  return null;
}
