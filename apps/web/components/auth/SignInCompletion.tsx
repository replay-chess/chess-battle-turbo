"use client";

// `auth_signin_completed` for a custom sign-in that Clerk finished on another step (phase-11 plan §10.1, S11). A password
// sign-in from a new device meets Clerk's Client Trust (an email code on /sign-in/factor-two, the prebuilt step) and
// a second-factor account its own step: SignInForm then hands over and is gone before the session exists. It leaves a
// pending marker (markSignInPending); this island, mounted with the providers (AppProviders), reports the completion
// once the session is active on whatever page the step lands on. It also starts the consent account sync after any
// sign-in or sign-up on this tab (FIX-1; review round 3: the account's stored choice wins over another
// person's device cookie). Renders nothing.
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import { trackAuth } from "@/lib/analytics/auth-events";
import { takeSignInPending } from "@/lib/auth/sign-in-pending";
import { consentSyncPending, markConsentSyncPending } from "@/lib/consent/sync-pending";

/** The auth pages (custom and prebuilt): a signed-out visitor here is about to sign in or up on this tab. */
const AUTH_PAGE = /^\/(sign-in|sign-up|sso-callback)(\/|$)/;

export function SignInCompletion() {
  const { isLoaded, isSignedIn } = useAuth();
  const pathname = usePathname() ?? "";
  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      // The prebuilt kill-switch pages and Clerk's own steps never call the custom flows' marker: the visit does.
      if (AUTH_PAGE.test(pathname)) markConsentSyncPending();
      return;
    }
    const method = takeSignInPending();
    if (method) trackAuth("auth_signin_completed", { method });
    // The consent account sync (lib/consent/account-sync.ts): only after a sign-in or sign-up flow on this tab, so an
    // ordinary page load asks for nothing. The sync clears the marker once it has a result.
    if (consentSyncPending()) void import("@/lib/consent/account-sync").then((m) => m.syncConsentAfterSignIn());
  }, [isLoaded, isSignedIn, pathname]);
  return null;
}
