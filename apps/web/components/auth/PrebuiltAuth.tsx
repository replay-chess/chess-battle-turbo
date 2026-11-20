"use client";

// Clerk's prebuilt components inside the v3 AuthShell (phase-11 plan D4, §7.4 step 4): the `auth-v3` kill-switch
// target for /sign-in and /sign-up (Edge Config `replay-ops.flags.auth_custom_flows` false) and the sub-steps the
// custom flows hand over (`/sign-in/factor-one`, `/sign-in/factor-two`, `/sign-up/continue`, …). Path routing, so a
// sub-step keeps its URL. The return banner stays above the component (plan §12.3 auth-prebuilt).
import { SignIn, SignUp } from "@clerk/nextjs";
import { useTheme } from "next-themes";
import { getClerkAuthShellAppearance } from "@/lib/clerk-theme";
import { useNoSwUser } from "./hooks";

export function PrebuiltSignIn({ returnPath, banner }: { returnPath: string | null; banner?: React.ReactNode }) {
  const { resolvedTheme } = useTheme();
  useNoSwUser();
  return (
    <div className="auth-prebuilt" data-testid="auth-prebuilt-sign-in">
      {banner}
      <SignIn
        routing="path"
        path="/sign-in"
        signUpUrl={returnPath ? `/sign-up?redirect_url=${encodeURIComponent(returnPath)}` : "/sign-up"}
        fallbackRedirectUrl={returnPath ?? "/home"}
        appearance={getClerkAuthShellAppearance(resolvedTheme)}
      />
    </div>
  );
}

export function PrebuiltSignUp({ returnPath, banner }: { returnPath: string | null; banner?: React.ReactNode }) {
  const { resolvedTheme } = useTheme();
  useNoSwUser();
  const onboarding = returnPath ? `/onboarding?redirect_url=${encodeURIComponent(returnPath)}` : "/onboarding";
  return (
    <div className="auth-prebuilt" data-testid="auth-prebuilt-sign-up">
      {banner}
      <SignUp
        routing="path"
        path="/sign-up"
        signInUrl={returnPath ? `/sign-in?redirect_url=${encodeURIComponent(returnPath)}` : "/sign-in"}
        fallbackRedirectUrl={onboarding}
        appearance={getClerkAuthShellAppearance(resolvedTheme)}
      />
    </div>
  );
}
