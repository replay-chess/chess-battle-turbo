"use client";

// Small client hooks of the auth forms (phase-11 plan S11–S14): a seconds countdown (rate limit, resend cooldown),
// the clerk-js watchdog (8 s → the service banner) and "tell the service worker nobody is signed in" on mount.
import { useEffect, useRef, useState } from "react";
import { CLERK_LOAD_TIMEOUT_MS } from "@/lib/auth/clerk-flows";
import { postSwUser } from "@/lib/pwa/sw-user";

/**
 * Seconds left of a countdown started with `start(n)`; 0 when idle. Ticks once a second and calls `onDone` at 0.
 * The display is the caller's (m:ss in an `aria-live="off"` span).
 */
export function useCountdown(onDone?: () => void): { left: number; start: (seconds: number) => void; stop: () => void } {
  const [until, setUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    if (until == null) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= until) {
        window.clearInterval(id);
        setUntil(null);
        done.current?.();
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [until]);
  const left = until == null ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
  return {
    left,
    start: (seconds: number) => {
      const t = Date.now();
      setNow(t);
      setUntil(t + Math.max(0, seconds) * 1000);
    },
    stop: () => setUntil(null),
  };
}

/** True once clerk-js has not loaded for CLERK_LOAD_TIMEOUT_MS (an ad blocker on the FAPI host, plan S11). */
export function useClerkStalled(isLoaded: boolean, timeoutMs: number = CLERK_LOAD_TIMEOUT_MS): boolean {
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (isLoaded) return;
    const id = window.setTimeout(() => setStalled(true), timeoutMs);
    return () => window.clearTimeout(id);
  }, [isLoaded, timeoutMs]);
  return stalled && !isLoaded;
}

/** Every auth page tells the service worker there is no current user (plan §11 "Service worker"). */
export function useNoSwUser(): void {
  useEffect(() => {
    postSwUser(null);
  }, []);
}
