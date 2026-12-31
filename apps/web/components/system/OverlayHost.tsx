"use client";

// OverlayHost (phase-11 plan §5.1, §8.6): keeps the overlay store (lib/overlays/store.ts) in step with the page. It
// renders nothing; each prompt renders itself from `useOverlayPresentation(kind)`.
// - the route: `usePathname()` decides the immersive (board) routes;
// - the viewport class: phones and iPad portrait (< 1100 px, the layout breakpoint) are `compact`;
// - the session modal: a read-only mirror of the session guard's store, so every other prompt steps aside while it is
//   open (§8.6 priority 1).
// Mounted once per tab by AppProviders (the Clerk/TanStack layouts). The root's ConsentRoot reads the same store
// without a host on marketing pages: there the context stays at its default (not immersive, not compact).
import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { sessionExpiredStore } from "@/components/system/session-guard";
import { useOverlayStore, SHORT_QUERY } from "@/lib/overlays/store";

const COMPACT_QUERY = "(max-width: 1099.98px)";

function subscribeCompact(onChange: () => void): () => void {
  const mq = window.matchMedia(COMPACT_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

export function OverlayHost() {
  const pathname = usePathname() ?? "/";
  const compact = useSyncExternalStore(
    subscribeCompact,
    () => window.matchMedia(COMPACT_QUERY).matches,
    () => false,
  );
  const sessionOpen = useSyncExternalStore(
    sessionExpiredStore.subscribe,
    () => sessionExpiredStore.get().open,
    () => false,
  );

  useEffect(() => {
    const mq = window.matchMedia(SHORT_QUERY);
    const sync = () => useOverlayStore.getState().setContext({ pathname, compact, short: mq.matches });
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [pathname, compact]);

  useEffect(() => {
    const { request, release } = useOverlayStore.getState();
    if (sessionOpen) request("session_expired");
    else release("session_expired");
  }, [sessionOpen]);

  return null;
}
