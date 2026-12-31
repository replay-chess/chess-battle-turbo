"use client";
// The paywalled `/join/<code>` and `/s/<code>` views follow the viewer's gate (phase-09 plan §5.5 `entitlement:changed`;
// verify-1 plan minor 7: only the hub listened). The trial or renewal usually happens in another tab (pricing, the
// hosted checkout), so this page re-asks the server when it becomes visible again, at most once per 5 s; with a live
// socket on the page the `entitlement:changed` event refreshes it at once (visible) or on return (hidden). The server
// re-decides the state (paywalled → default), as it does after a 402.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useEntitlementEvents } from "@/lib/realtime/handlers/entitlement";

export const REFRESH_MIN_GAP_MS = 5_000;

/** True when a return to the page should refresh it now (`last` = the previous refresh, epoch ms). */
export function shouldRefreshOnReturn(visible: boolean, now: number, last: number): boolean {
  return visible && now - last >= REFRESH_MIN_GAP_MS;
}

/** The `visibilitychange` handler: refreshes on a return to the page, at most once per REFRESH_MIN_GAP_MS. */
export function returnRefresher(refresh: () => void, visible: () => boolean, now: () => number): () => void {
  let last = now();
  return () => {
    const t = now();
    if (!shouldRefreshOnReturn(visible(), t, last)) return;
    last = t;
    refresh();
  };
}

export function useRefreshWhenEntitled(enabled: boolean): void {
  const router = useRouter();
  // `entitlement:changed` on this page's socket: P4's handler refreshes the route when the gate decision changes
  // (visible tab at once, hidden tab on return; refreshDecision in lib/realtime/handlers/entitlement.test.ts).
  useEntitlementEvents({ enabled });
  useEffect(() => {
    if (!enabled) return;
    const onVisible = returnRefresher(() => router.refresh(), () => document.visibilityState === "visible", Date.now);
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled, router]);
}
