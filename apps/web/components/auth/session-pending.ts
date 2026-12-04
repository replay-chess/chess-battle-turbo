"use client";

// "Signing you in…" for Clerk's prebuilt <SignIn>/<SignUp> (fix-r2, staging 2026-12-04: after the email code the empty
// "Continue to ReplayChess" form showed again for ~3 s, and /home came 5–7 s after the code).
//
// Why the component cannot say it itself: on a completed attempt clerk-js calls `setActive({ session, redirectUrl })`,
// which first awaits `window.__unstable__onBeforeSetActive(intent)` — @clerk/nextjs's App Router provider sets it and
// runs a server action that invalidates the router cache (a full server round trip) — then navigates, and only after
// that navigation publishes the new session to React (`useAuth()` stays signed out the whole time; round 1's attempt
// read it and never saw the change). Meanwhile the prebuilt component has finished its flow and draws its first step.
// The provider's hook is the one moment we can see from outside, so it is wrapped (the original always runs, and its
// promise is returned unchanged): a sign-in or sign-up intent (anything but "sign-out") marks the page pending, and the
// page swaps the component for a status line until the navigation replaces the page.
import { useEffect, useState } from "react";

type BeforeSetActive = ((intent?: string) => unknown) & { rcWrapped?: true };
type ClerkWindow = { __unstable__onBeforeSetActive?: BeforeSetActive };

/** Wraps the provider's hook once; `onPending` runs for every intent but "sign-out". Returns false if no hook yet. */
export function wrapBeforeSetActive(w: ClerkWindow, onPending: () => void): boolean {
  const original = w.__unstable__onBeforeSetActive;
  if (typeof original !== "function") return false;
  if (original.rcWrapped) return true;
  const wrapped: BeforeSetActive = (intent?: string) => {
    if (intent !== "sign-out") onPending();
    return original(intent);
  };
  wrapped.rcWrapped = true;
  w.__unstable__onBeforeSetActive = wrapped;
  return true;
}

/** True from the moment Clerk starts activating the new session on this page. */
export function useSessionPending(): boolean {
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const w = window as unknown as ClerkWindow;
    const mark = () => setPending(true);
    if (wrapBeforeSetActive(w, mark)) return;
    // The provider sets its hook in a layout effect, before this effect runs; keep looking briefly in case it did not.
    const id = window.setInterval(() => {
      if (wrapBeforeSetActive(w, mark)) window.clearInterval(id);
    }, 100);
    const stop = window.setTimeout(() => window.clearInterval(id), 10_000);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(stop);
    };
  }, []);
  return pending;
}
