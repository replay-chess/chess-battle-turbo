"use client";

// Sign in (phase-11 plan S11, §5.3, §8.4; DR/V3SignIn, V3iPhoneSignIn, V3iPadSignIn). States: default, loading,
// wrong_password, unknown_email, rate_limited, oauth_loading (+ the `?oauth=cancelled` and service banners).
// Clerk custom flow through lib/auth/clerk-flows.ts: `signIn.password({ identifier, password })` → complete →
// finalize → postSwUser(null) → router.replace(safe redirect_url ?? /home). "Keep me signed in" is omitted (Q8).
// `demo` (the /dev/ui/p11/sign-in route) renders one board state and calls nothing.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth, useClerk, useSignIn } from "@clerk/nextjs";
import { ShieldCheck } from "lucide-react";
import type { ReturnTarget } from "@repo/contracts/http/return-target";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { trackAuth } from "@/lib/analytics/auth-events";
import { markSignInPending } from "@/lib/auth/sign-in-pending";
import { AUTH_COPY, formatCountdown, mapClerkError, type MappedClerkError } from "@/lib/auth/clerk-errors";
import { clerkUnavailable, signInWithOAuth, signInWithPassword, type OAuthStrategy } from "@/lib/auth/clerk-flows";
import { returnBannerParts } from "@/lib/navigation/return-to";
import { AuthBanner } from "./AuthBanner";
import type { SignInState } from "./states";
import { ErrorText, authHref } from "./ErrorText";
import { useClerkStalled, useCountdown, useNoSwUser } from "./hooks";
import { OAuthButtons } from "./OAuthButtons";
import { AuthInput, PasswordField } from "./PasswordField";


export type SignInFormProps = {
  /** The safe return path (already through safeReturnPath on the server), or null. */
  returnPath: string | null;
  target: ReturnTarget | null;
  initialEmail: string;
  oauthCancelled: boolean;
  /** Dev route: show this board state; no Clerk call. */
  demo?: { state: SignInState; returnNote?: boolean };
};

const DEMO_ERRORS: Partial<Record<SignInState, MappedClerkError>> = {
  wrong_password: mapClerkError({ errors: [{ code: "form_password_incorrect" }] }, "sign-in"),
  unknown_email: mapClerkError({ errors: [{ code: "form_identifier_not_found" }] }, "sign-in"),
  rate_limited: mapClerkError({ status: 429, retryAfter: 30, errors: [{ code: "too_many_requests" }] }, "sign-in"),
};

export function SignInForm({ returnPath, target, initialEmail, oauthCancelled, demo }: SignInFormProps) {
  const router = useRouter();
  // Clerk Core 3: the sign-in resource has no `isLoaded`; useAuth() re-renders once clerk-js has loaded.
  const { signIn } = useSignIn();
  const { isLoaded } = useAuth();
  const clerk = useClerk();
  const stalled = useClerkStalled(isLoaded || !!demo);
  const [email, setEmail] = useState(initialEmail || (demo ? "knightowl88@gmail.com" : ""));
  const [password, setPassword] = useState(demo ? "correct-horse" : "");
  const [phase, setPhase] = useState<"idle" | "loading" | "oauth">(
    demo?.state === "loading" ? "loading" : demo?.state === "oauth_loading" ? "oauth" : "idle",
  );
  const [oauthStrategy, setOauthStrategy] = useState<OAuthStrategy | null>(demo?.state === "oauth_loading" ? "oauth_google" : null);
  const [error, setError] = useState<MappedClerkError | null>(demo ? (DEMO_ERRORS[demo.state] ?? null) : null);
  const [empty, setEmpty] = useState<{ email?: string; password?: string }>({});
  const countdown = useCountdown(() => setError(null));
  const googleRef = useRef<HTMLButtonElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  useNoSwUser();

  useEffect(() => {
    if (demo) return;
    trackAuth("auth_signin_viewed", { has_return_target: !!target, target_kind: target?.kind ?? "none", form: "custom" });
  }, [demo, target]);

  const destination = returnPath ?? "/home";
  const rateLimited = error?.state === "rate_limited";
  const secondsLeft = demo?.state === "rate_limited" ? (error?.retryAfterSec ?? 30) : countdown.left;
  const busy = phase !== "idle" || rateLimited;
  const showReturn = !!target && !rateLimited && (demo?.returnNote ?? true);

  const fail = (e: MappedClerkError) => {
    trackAuth("auth_signin_failed", { code: e.code });
    setError(e);
    if (e.state === "rate_limited") countdown.start(e.retryAfterSec ?? 30);
    requestAnimationFrame(() => {
      if (e.oauthOnly) googleRef.current?.focus();
      else if (e.field === "email") emailRef.current?.focus();
      else if (e.field === "password") passwordRef.current?.focus();
    });
  };

  const onSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (demo || busy) return;
    const missing = { email: email.trim() ? undefined : AUTH_COPY.emptyEmail, password: password ? undefined : "Enter your password." };
    setEmpty(missing);
    if (missing.email || missing.password) {
      (missing.email ? emailRef : passwordRef).current?.focus();
      return;
    }
    if (!isLoaded) return fail(clerkUnavailable("sign-in").error);
    setError(null);
    setPhase("loading");
    trackAuth("auth_signin_submitted", { method: "password" });
    const out = await signInWithPassword(signIn, { identifier: email.trim(), password });
    if (out.kind === "complete") {
      trackAuth("auth_signin_completed", { method: "password" });
      router.replace(destination);
      return;
    }
    if (out.kind === "continue") {
      // Clerk finishes on its own step (Client Trust's email code, a second factor): the completion is reported by
      // SignInCompletion once the session is active.
      markSignInPending("password");
      router.push(`/sign-in/${out.step}${returnPath ? `?redirect_url=${encodeURIComponent(returnPath)}` : ""}`);
      return;
    }
    setPhase("idle");
    fail(out.error);
  };

  const onOAuth = async (strategy: OAuthStrategy) => {
    if (demo || busy) return;
    if (!isLoaded) return fail(clerkUnavailable("sign-in").error);
    setError(null);
    setOauthStrategy(strategy);
    setPhase("oauth");
    trackAuth("auth_signin_submitted", { method: strategy === "oauth_apple" ? "apple" : "google" });
    const err = await signInWithOAuth(clerk, { strategy, returnPath, complete: destination });
    if (err) {
      setPhase("idle");
      setOauthStrategy(null);
      fail(err.error);
    }
  };

  const emailError = empty.email ?? (error?.field === "email" ? <ErrorText error={error} email={email} returnPath={returnPath} /> : undefined);
  const passwordError =
    empty.password ?? (error?.field === "password" ? <ErrorText error={error} email={email} returnPath={returnPath} /> : undefined);
  const banner = error?.banner === "service" ? error.message : stalled ? AUTH_COPY.service : null;
  const bannerParts = target ? returnBannerParts(target) : null;

  return (
    <form className="auth-form" aria-labelledby="si-h" noValidate onSubmit={onSubmit} data-testid="sign-in-form" data-state={demo?.state}>
      <div className="flex flex-col gap-1.5">
        <h1 id="si-h" className="auth-h1">
          Sign In
        </h1>
        <p className="m-0 text-cb-text-soft">Welcome back. Your games and Mistake Bank are where you left them.</p>
      </div>

      {showReturn && bannerParts ? (
        <AuthBanner tone="note" role="note" icon="arrow" data-testid="auth-return-banner">
          {bannerParts.lead} <strong className="font-medium">{bannerParts.label}</strong>
          {bannerParts.tail}
        </AuthBanner>
      ) : null}
      {rateLimited ? (
        <AuthBanner tone="warn" role="alert" icon="clock" data-testid="auth-rate-limited">
          {error?.retryAfterSec != null ? (
            <>
              Too many attempts. Try again in{" "}
              <span className="font-mono" aria-live="off" data-testid="auth-countdown">
                {formatCountdown(secondsLeft)}
              </span>
              , or reset your password.
            </>
          ) : (
            error?.message
          )}
        </AuthBanner>
      ) : null}
      {oauthCancelled && !error ? (
        <AuthBanner tone="info" role="status" data-testid="auth-oauth-cancelled">
          Google sign-in was cancelled.
        </AuthBanner>
      ) : null}
      {banner ? (
        <AuthBanner
          tone="bad"
          role="alert"
          data-testid="auth-service-banner"
          action={
            stalled ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => window.location.reload()}>
                Retry
              </Button>
            ) : undefined
          }
        >
          {banner}
        </AuthBanner>
      ) : null}

      <OAuthButtons loading={phase === "oauth" ? oauthStrategy : null} disabled={busy} onStart={onOAuth} googleRef={googleRef} />
      <div className="auth-or">or</div>

      <Field id="si-email" label="Email" error={emailError}>
        <AuthInput
          inputRef={emailRef}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          disabled={busy}
          onChange={(e) => {
            setEmail(e.target.value);
            if (empty.email) setEmpty((m) => ({ ...m, email: undefined }));
          }}
        />
      </Field>
      <PasswordField
        id="si-password"
        label="Password"
        value={password}
        onChange={(v) => {
          setPassword(v);
          if (empty.password) setEmpty((m) => ({ ...m, password: undefined }));
        }}
        autoComplete="current-password"
        error={passwordError}
        disabled={busy}
        inputRef={passwordRef}
      />
      <div className="-mt-1.5 flex items-center justify-end">
        <Link
          href={authHref("/reset-password", { email: email.trim() || null, redirect_url: returnPath })}
          className="tap-target text-ui text-cb-text underline decoration-current/25 underline-offset-3"
          prefetch={false}
          onClick={() => trackAuth("auth_reset_clicked", {})}
          data-testid="auth-forgot"
        >
          Forgot password?
        </Link>
      </div>
      <div id="clerk-captcha" />
      <Button
        type="submit"
        variant="primary"
        block
        className="auth-btn"
        loading={phase === "loading"}
        loadingLabel="Signing in…"
        disabled={rateLimited || phase === "oauth"}
        data-testid="auth-submit"
      >
        Continue
      </Button>
      <p className="m-0 text-center text-sm">
        No account?{" "}
        <Link href={authHref("/sign-up", { redirect_url: returnPath })} className="tap-target font-medium text-cb-text" prefetch={false}>
          Start a free trial
        </Link>
      </p>
      <p className="auth-tall m-0 flex items-center justify-center gap-1.5 text-xs text-cb-text-soft">
        <ShieldCheck aria-hidden="true" className="size-3" />
        Sign-in secured by Clerk
      </p>
    </form>
  );
}
