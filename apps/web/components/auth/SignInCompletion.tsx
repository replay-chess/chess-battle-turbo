"use client";

// `auth_signin_completed` for a custom sign-in that Clerk finished on another step (phase-11 plan §10.1, S11). A password
// sign-in from a new device meets Clerk's Client Trust (an email code on /sign-in/factor-two, the prebuilt step) and
// a second-factor account its own step: SignInForm then hands over and is gone before the session exists. It leaves a
// pending marker (markSignInPending); this island, mounted with the providers (AppProviders), reports the completion
// once the session is active on whatever page the step lands on. It also starts the consent account sync after any
// custom sign-in or sign-up (FIX-1). Renders nothing.
import { useEffect } from "react";
import { useAuth } from "@clerk/nextjs";
import { trackAuth } from "@/lib/analytics/auth-events";
import { takeSignInPending } from "@/lib/auth/sign-in-pending";
import { takeConsentSyncPending } from "@/lib/consent/sync-pending";

export function SignInCompletion() {
  const { isLoaded, isSignedIn } = useAuth();
  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    const method = takeSignInPending();
    if (method) trackAuth("auth_signin_completed", { method });
    // A consent choice this device made while signed out reaches the account (lib/consent/account-sync.ts, FIX-1): only
    // after a sign-in or sign-up flow this tab ran, so an ordinary page load asks for nothing.
    if (takeConsentSyncPending()) void import("@/lib/consent/account-sync").then((m) => m.syncConsentAfterSignIn());
  }, [isLoaded, isSignedIn]);
  return null;
}
