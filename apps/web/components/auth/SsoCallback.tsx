"use client";

// /sso-callback (phase-11 plan S15): "Signing you in…" while Clerk finishes the OAuth redirect
// (`handleRedirectCallback`); a sign-in lands on the return path or /home, a new account on onboarding. An error (the
// visitor cancelled at Google), or no Google flow in progress in this browser → /sign-in?oauth=cancelled&redirect_url=<r>.
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useAuth, useClerk } from "@clerk/nextjs";
import { Spinner } from "@/components/ui/spinner";
import { trackAuth } from "@/lib/analytics/auth-events";
import { authHref } from "./ErrorText";
import { useNoSwUser } from "./hooks";

export function SsoCallback({ returnPath }: { returnPath: string | null }) {
  const clerk = useClerk();
  // useAuth() re-renders this island when Clerk finishes loading; `clerk.loaded` alone is a property of a stable object
  // and never did (the page sat on "Signing you in…" when Clerk loaded after the first render).
  const { isLoaded } = useAuth();
  const router = useRouter();
  const started = useRef(false);
  useNoSwUser();

  useEffect(() => {
    if (!isLoaded || !clerk.loaded || started.current) return;
    started.current = true;
    const cancelled = () => {
      trackAuth("auth_oauth_returned", { provider: "google", outcome: "cancelled" });
      router.replace(authHref("/sign-in", { oauth: "cancelled", redirect_url: returnPath }));
    };
    // No Google sign-in or sign-up in progress in this browser (an old tab, a shared link, the back button after the
    // flow ended): Clerk has nothing to finish and would leave "Signing you in…" up for good.
    const signIn = clerk.client?.signIn;
    const signUp = clerk.client?.signUp;
    const inProgress =
      Boolean(signIn?.firstFactorVerification?.strategy?.startsWith("oauth_")) ||
      Boolean(signUp?.verifications?.externalAccount?.status) ||
      Boolean(clerk.session);
    if (!inProgress) {
      cancelled();
      return;
    }
    clerk
      .handleRedirectCallback({
        signInFallbackRedirectUrl: returnPath ?? "/home",
        signUpFallbackRedirectUrl: authHref("/onboarding", { redirect_url: returnPath }),
        continueSignUpUrl: "/sign-up",
      })
      .then(() => trackAuth("auth_oauth_returned", { provider: "google", outcome: "ok" }))
      .catch(cancelled);
  }, [clerk, isLoaded, returnPath, router]);

  return (
    <main className="flex h-dvh items-center justify-center bg-cb-bg text-cb-text" data-testid="sso-callback">
      <p role="status" className="m-0 flex items-center gap-2 text-body">
        <Spinner />
        Signing you in…
      </p>
    </main>
  );
}
