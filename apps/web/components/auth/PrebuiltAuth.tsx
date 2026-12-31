"use client";

// Clerk's prebuilt components inside the v3 AuthShell (phase-11 plan D4, §7.4 step 4): the `auth-v3` kill-switch
// target for /sign-in and /sign-up (Edge Config `replay-ops.flags.auth_custom_flows` false) and the sub-steps the
// custom flows hand over (`/sign-in/factor-one`, `/sign-in/factor-two`, `/sign-up/continue`, …). Path routing, so a
// sub-step keeps its URL. The return banner stays above the component (plan §12.3 auth-prebuilt).
import { useEffect, useRef } from "react";
import { SignIn, SignUp } from "@clerk/nextjs";
import { useTheme } from "next-themes";
import type { EventProps } from "@repo/analytics";
import { trackAuth } from "@/lib/analytics/auth-events";
import type { SignUpMetadata } from "@/lib/auth/clerk-flows";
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

/** Which form drew the page (`auth_signin_viewed.form` / `auth_signup_viewed.form`). */
export type AuthForm = "prebuilt" | "custom";

/**
 * fix-r28: the funnel's first step for Clerk's prebuilt forms. The custom forms send `auth_signin_viewed` /
 * `auth_signup_viewed` themselves; with the prebuilt forms (the default, `auth_custom_flows` off) nothing did, so the
 * sign-up funnel had no top. Sent once per mount, only by the page that passes `viewed` (the first step, never a
 * sub-step such as `/sign-in/factor-one`); consent-gated like every client event.
 */
function useViewedOnce(send: (() => void) | null): void {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current || !send) return;
    sent.current = true;
    send();
  }, [send]);
}

export function PrebuiltSignIn({
  returnPath,
  banner,
  form = "prebuilt",
  viewed,
}: {
  returnPath: string | null;
  banner?: React.ReactNode;
  form?: AuthForm;
  /** `auth_signin_viewed` properties; absent on a sub-step page (nothing is sent). */
  viewed?: Omit<EventProps<"auth_signin_viewed">, "form">;
}) {
  const { resolvedTheme } = useTheme();
  useNoSwUser();
  const pending = useSessionPending();
  const hasTarget = viewed?.has_return_target;
  const targetKind = viewed?.target_kind;
  useViewedOnce(
    hasTarget === undefined || targetKind === undefined
      ? null
      : () => trackAuth("auth_signin_viewed", { has_return_target: hasTarget, target_kind: targetKind, form }),
  );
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

export function PrebuiltSignUp({
  returnPath,
  banner,
  form = "prebuilt",
  viewed,
  metadata,
}: {
  returnPath: string | null;
  banner?: React.ReactNode;
  form?: AuthForm;
  /** `auth_signup_viewed` properties; absent on a sub-step page (nothing is sent). */
  viewed?: Omit<EventProps<"auth_signup_viewed">, "form">;
  /**
   * fix-r28: Clerk `unsafeMetadata` of the new user (`{ signupSource, planIntent, v, ft? }`), as the custom form sends
   * it. Without it every prebuilt sign-up reached `account_created` with `signup_source: "none"`.
   */
  metadata?: SignUpMetadata;
}) {
  const { resolvedTheme } = useTheme();
  useNoSwUser();
  const onboarding = returnPath ? `/onboarding?redirect_url=${encodeURIComponent(returnPath)}` : "/onboarding";
  const pending = useSessionPending();
  const source = viewed?.source;
  const plan = viewed?.plan;
  useViewedOnce(source === undefined || plan === undefined ? null : () => trackAuth("auth_signup_viewed", { source, plan, form }));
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
        {...(metadata ? { unsafeMetadata: metadata } : {})}
        appearance={getClerkAuthShellAppearance(resolvedTheme)}
      />
      </div>
    </div>
  );
}
