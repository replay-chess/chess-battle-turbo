"use client";
// A hub CTA navigates after its request succeeded (the game, the share page, the queue). When that `router.push` is
// superseded (Clerk's load-time server action and the App Router refresh land on top of it, INTEGRATE-FULL §5.1, QA
// open 1), the page stays on /play and the button stayed pending for good. So: if the page is still on the same path
// PUSH_RETRY_MS later, push once more; if it is still there another PUSH_RETRY_MS later, give the button back.
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

export const PUSH_RETRY_MS = 8_000;

/** The navigation did not happen: the page is still on the path it was pushed from. Pure (unit-tested). */
export function pushSuperseded(fromPath: string, nowPath: string): boolean {
  return fromPath === nowPath;
}

/** What guardPush needs from the page: the router's push, the button's pending state, the path, a timer. */
export type GuardedPushDeps = {
  push: (href: string) => void;
  setNavigating: (on: boolean) => void;
  path: () => string;
  schedule: (fn: () => void, ms: number) => void;
};

/**
 * Pushes `href`; PUSH_RETRY_MS later, still on the same path → push once more; another PUSH_RETRY_MS later, still there →
 * the button is given back. Timer-driven and free of React (unit-tested with mock timers; verify-2 tests-quality N5).
 */
export function guardPush(href: string, deps: GuardedPushDeps): void {
  deps.setNavigating(true);
  deps.push(href);
  const from = deps.path();
  deps.schedule(() => {
    if (!pushSuperseded(from, deps.path())) return;
    deps.push(href);
    deps.schedule(() => {
      if (pushSuperseded(from, deps.path())) deps.setNavigating(false);
    }, PUSH_RETRY_MS);
  }, PUSH_RETRY_MS);
}

export function useGuardedPush(setNavigating: (on: boolean) => void): (href: string) => void {
  const router = useRouter();
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    const list = timers.current;
    return () => list.forEach(clearTimeout);
  }, []);
  return (href: string) =>
    guardPush(href, {
      push: (h) => router.push(h),
      setNavigating,
      path: () => window.location.pathname,
      schedule: (fn, ms) => {
        timers.current.push(setTimeout(fn, ms));
      },
    });
}
