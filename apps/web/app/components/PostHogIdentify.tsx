"use client";

import { useEffect } from "react";
import { useAuth, useUser } from "@clerk/nextjs";
import { memberStateOf, usePosthogIdentity } from "@/lib/analytics/identify";
import { withPosthog } from "@/lib/analytics/posthog-client";
import { useCachedMe } from "@/lib/api/queries/cached-me";
import { CONSENT_BAR } from "@/lib/p11/switches";

/**
 * Ties PostHog events to the signed-in Clerk user and clears the identity on
 * sign-out. PostHog itself is initialised in instrumentation-client.ts.
 *
 * Phase 11 (plan D6, §8.5; WP-G): with NEXT_PUBLIC_CONSENT_BAR on, the consent-aware island below replaces today's
 * component (interface check R0.2: the legacy branch stays while the switch exists and goes in the post-flip cleanup).
 * It identifies by the reference id from the cached viewer (qk.me(), read from the cache without creating the query, so
 * it never adds a request) and only once analytics is allowed. With the switch off the build compiles today's component only.
 */
export function PostHogIdentify() {
  return CONSENT_BAR ? <ConsentAwareIdentify /> : <LegacyPostHogIdentify />;
}

function ConsentAwareIdentify() {
  const { isLoaded, isSignedIn } = useAuth();
  // The cached viewer, never a request of its own (lib/api/queries/cached-me.ts, FIX-1 / verify-1 plan M1).
  const me = useCachedMe();
  // fix-r29: a seeded viewer (the (app), onboarding and checkout layouts put qk.me() in the server-rendered cache only
  // for a signed-in request) is known at hydration; waiting for clerk-js to load left every event before that with
  // `member_state: "unknown"`. Once Clerk has loaded, its answer decides (a sign-out on this page).
  const signedIn = isLoaded ? Boolean(isSignedIn) : Boolean(me);
  const ref = signedIn ? (me?.user.ref ?? null) : null;
  const ready = me ? true : Boolean(isLoaded) && !isSignedIn;
  usePosthogIdentity(ref, memberStateOf(me?.entitlement), ready);
  return null;
}

function LegacyPostHogIdentify() {
  const { isLoaded, user } = useUser();

  useEffect(() => {
    if (!isLoaded || !process.env.NEXT_PUBLIC_POSTHOG_KEY) return;
    withPosthog((posthog) => {
      if (user) posthog.identify(user.id, { username: user.username ?? undefined });
      else if (posthog._isIdentified()) posthog.reset();
    });
  }, [isLoaded, user]);

  return null;
}
