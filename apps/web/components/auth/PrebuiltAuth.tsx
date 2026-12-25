"use client";

// Clerk's prebuilt components inside the v3 AuthShell (phase-11 plan D4, §7.4 step 4): the `auth-v3` kill-switch
// target for /sign-in and /sign-up (Edge Config `replay-ops.flags.auth_custom_flows` false) and the sub-steps the
// custom flows hand over (`/sign-in/factor-one`, `/sign-in/factor-two`, `/sign-up/continue`, …). Path routing, so a
// sub-step keeps its URL. The return banner stays above the component (plan §12.3 auth-prebuilt).
import { SignIn, SignUp } from "@clerk/nextjs";
import { useTheme } from "next-themes";
import { getClerkAuthShellAppearance } from "@/lib/clerk-theme";
import { Spinner } from "@/components/ui/spinner";
import { useNoSwUser } from "./hooks";
import { useSessionPending } from "./session-pending";

/** Shown in place of the prebuilt component once Clerk activates the new session (./session-pending.ts). */
function SigningIn({ text }: { text: string }) {
  return (
    <div role="status" aria-live="polite" data-testid="auth-signing-in" className="flex items-center gap-2.5 py-6 text-ui text-cb-text-soft">
      <Spinner size="sm" />
      {text}
    </div>
  );
}

export function PrebuiltSignIn({ returnPath, banner }: { returnPath: string | null; banner?: React.ReactNode }) {
  const { resolvedTheme } = useTheme();
  useNoSwUser();
  const pending = useSessionPending();
  return (
    <div className="auth-prebuilt" data-testid="auth-prebuilt-sign-in" data-pending={pending ? "" : undefined}>
      {banner}
      {pending ? <SigningIn text="Signing you in…" /> : null}
      {/* Kept mounted (Clerk is mid-navigation), only hidden. */}
      <div hidden={pending}>
      <SignIn
        routing="path"
        path="/sign-in"
        signUpUrl={returnPath ? `/sign-up?redirect_url=${encodeURIComponent(returnPath)}` : "/sign-up"}
        // Never Clerk's sign-in-or-up: with a sign-in URL and no provider-level sign-up URL, <SignIn> turns an unknown
        // email into its own /sign-in/create sign-up (skipping our /sign-up page and its onboarding redirect). Off: the
        // "couldn't find your account" error and the link to /sign-up (core3-fix B).
        withSignUp={false}
        fallbackRedirectUrl={returnPath ?? "/home"}
        appearance={getClerkAuthShellAppearance(resolvedTheme)}
      />
      </div>
    </div>
  );
}

export function PrebuiltSignUp({ returnPath, banner }: { returnPath: string | null; banner?: React.ReactNode }) {
  const { resolvedTheme } = useTheme();
  useNoSwUser();
  const onboarding = returnPath ? `/onboarding?redirect_url=${encodeURIComponent(returnPath)}` : "/onboarding";
  const pending = useSessionPending();
  return (
    <div className="auth-prebuilt" data-testid="auth-prebuilt-sign-up" data-pending={pending ? "" : undefined}>
      {banner}
      {pending ? <SigningIn text="Setting up your account…" /> : null}
      <div hidden={pending}>
      <SignUp
        routing="path"
        path="/sign-up"
        signInUrl={returnPath ? `/sign-in?redirect_url=${encodeURIComponent(returnPath)}` : "/sign-in"}
        fallbackRedirectUrl={onboarding}
        appearance={getClerkAuthShellAppearance(resolvedTheme)}
      />
      </div>
    </div>
  );
}
