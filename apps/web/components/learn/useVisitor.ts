"use client";

/**
 * useVisitor() (P8 plan D8-21, §4 "Visitor kinds"): who is looking at a public Learn page, from the client hint
 * (lib/auth/client-hint.ts: `__client_uat` + the unverified `md` claim of `__session`). It makes **no request** and
 * loads **no clerk-js**: it reads `document.cookie`.
 *
 * - Server render and hydration: `out` (the server snapshot), so the static HTML is the signed-out variant and
 *   hydration never mismatches. Right after hydration React re-renders with the client snapshot (no layout shift:
 *   `MemberCta` keeps one box for all four variants).
 * - It re-reads the cookie when the tab comes back (`visibilitychange`, `focus`, `pageshow`) and when fresh-token.ts
 *   refreshed the session (`CLIENT_HINT_EVENT`).
 *
 * Deliberately not `useAuth()` even though this base still mounts a root ClerkProvider: the hint is the same claim
 * (clerk-js keeps the cookie fresh while it runs), answers before Clerk loads, and keeps working when P11 removes
 * Clerk from the marketing layouts (P11 D2), so public islands never import Clerk.
 */
import { useSyncExternalStore } from "react";
import { CLIENT_HINT_EVENT, currentClientHint, SIGNED_OUT_HINT, type ClientHint, type VisitorKind } from "@/lib/auth/client-hint";

export type { VisitorKind } from "@/lib/auth/client-hint";

const EVENTS = ["visibilitychange", "focus", "pageshow", CLIENT_HINT_EVENT] as const;

function subscribe(onChange: () => void): () => void {
  for (const e of EVENTS) (e === "visibilitychange" ? document : window).addEventListener(e, onChange);
  return () => {
    for (const e of EVENTS) (e === "visibilitychange" ? document : window).removeEventListener(e, onChange);
  };
}

// The snapshot must be referentially stable while the cookie is unchanged: cache the parse per cookie string.
let lastCookie: string | null = null;
let lastHint: ClientHint | null = null;
function clientSnapshot(): ClientHint {
  const cookie = document.cookie;
  if (cookie !== lastCookie || !lastHint) {
    lastCookie = cookie;
    lastHint = currentClientHint();
  }
  return lastHint;
}

const serverSnapshot = (): ClientHint => SIGNED_OUT_HINT;

/** The full hint (kind, initials, username, expiry). */
export function useClientHint(): ClientHint {
  return useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot);
}

/** The visitor kind: "out" | "none" | "lapsed" | "member". */
export function useVisitor(): VisitorKind {
  return useClientHint().kind;
}
