"use client";

// Online for the app (the chip, the palette's network-only rows, the Learn and Play CTAs). Apart from OnlineChip.tsx so a
// page that only reads the connection does not load the chip, its Tag and icons (ci-resume, /legends/positions budget).
import { useSyncExternalStore } from "react";
import { useOnlineState } from "@/lib/offline/useOnline";
import { PWA_V3 } from "@/lib/p11/switches";

function subscribe(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

/** navigator.onLine as a store; the server snapshot is online. */
function useNavigatorOnline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
}

/**
 * Phase 11 (plan §8.9, §2.4; NEXT_PUBLIC_PWA_V3): the probed connection (lib/offline/useOnline.ts: `/api/health`, the
 * captive portal, "Back online" only after a good probe). Off: navigator.onLine, as before.
 */
function useProbedOnline(): boolean {
  const { status } = useOnlineState();
  return status === "online" || status === "back_online";
}

/** Online for the app (the chip, the palette's network-only rows). */
export const useOnline: () => boolean = PWA_V3 ? useProbedOnline : useNavigatorOnline;
