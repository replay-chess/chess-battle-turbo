// PostHog identity (phase-11 plan §8.5 "identify(me.user.ref) is called by the (app) layout island once PostHog has
// loaded", §10.1 super properties, §10.3 "Sentry.setUser({ id: referenceId })"; owner WP-G).
//
// With NEXT_PUBLIC_CONSENT_BAR on, PostHog may load late (after the visitor's choice) or never, and the root has no
// viewer: the Clerk/TanStack layouts' island (app/components/PostHogIdentify.tsx, on branch) calls
// `usePosthogIdentity(ref, memberState)`, which identifies by the user's **reference id** (never the Clerk id, the
// email or the name) whenever analytics is allowed, and again if consent arrives later on the same page. Signed out,
// an identified client is reset. Sentry's user is `{ id: ref }` (errors are essential; no consent needed, no PII).
"use client";

import { useEffect, useSyncExternalStore } from "react";
import { analyticsAllowed, subscribeConsent } from "@/lib/consent/store";
import { withSentry } from "@/lib/sentry/lazy";
import { withPosthog } from "./posthog-client";
import type { MemberState } from "./super-props";

/** The `member_state` super property of an entitlement (qk.me()). */
export function memberStateOf(entitlement: { member: boolean; trial: { active: boolean } } | null | undefined): MemberState {
  if (!entitlement) return "unknown";
  if (entitlement.trial.active) return "trial";
  return entitlement.member ? "member" : "none";
}

/** Identifies (ref) or resets (null) the PostHog client; a no-op until analytics is allowed and the client loads. */
export function identifyViewer(ref: string | null, memberState: MemberState = "unknown"): void {
  withPosthog((posthog) => {
    if (ref) {
      if (posthog.get_distinct_id() !== ref) posthog.identify(ref);
      posthog.register({ signed_in: true, member_state: memberState });
    } else {
      if (posthog._isIdentified()) posthog.reset();
      posthog.register({ signed_in: false, member_state: "unknown" });
    }
  });
}

/** Sentry's user: the reference id only (cleared at sign-out by lib/auth/sign-out.ts). */
export function setSentryViewer(ref: string | null): void {
  withSentry((sentry) => sentry.setUser(ref ? { id: ref } : null));
}

const getServerSnapshot = () => false;

/** The island hook: keeps PostHog's identity and Sentry's user in step with the viewer and with consent. */
export function usePosthogIdentity(ref: string | null, memberState: MemberState, ready: boolean): void {
  const allowed = useSyncExternalStore(subscribeConsent, analyticsAllowed, getServerSnapshot);
  useEffect(() => {
    if (!ready) return;
    setSentryViewer(ref);
  }, [ready, ref]);
  useEffect(() => {
    if (!ready || !allowed) return;
    identifyViewer(ref, memberState);
  }, [ready, allowed, ref, memberState]);
}
