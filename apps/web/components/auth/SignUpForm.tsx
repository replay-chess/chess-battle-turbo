"use client";

// Sign up (phase-11 plan S12, §8.4; DR/V3SignUp, V3iPhoneSignUp, V3iPadSignUp). States: default, loading,
// email_taken, weak_password, empty_fields (+ oauth_loading). Validation on blur and on submit, never per keystroke.
// Submit → `signUp.create({ emailAddress, password, unsafeMetadata: { signupSource, planIntent, v: 1 } })` →
// `signUp.verifications.sendEmailCode()` → /sign-up/verify. Google skips verification and goes
// to onboarding. `?change=1` (from "Use a different email") updates the sign-up in progress instead of starting over.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth, useClerk, useSignUp } from "@clerk/nextjs";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { trackAuth } from "@/lib/analytics/auth-events";
import { AUTH_COPY, mapClerkError, type MappedClerkError } from "@/lib/auth/clerk-errors";
import {
  PASSWORD_MIN,
  changeSignUpEmail,
  clerkUnavailable,
  hasPendingEmailVerification,
  signUpWithOAuth,
  signUpWithPassword,
  type OAuthStrategy,
  type SignUpMetadata,
} from "@/lib/auth/clerk-flows";
import { signupSourceKind } from "@/lib/auth/signup-source";
import { AuthBanner } from "./AuthBanner";
import type { SignUpState } from "./states";
import { SIGN_UP_CHECKS } from "./aside-model";
import { ErrorText, authHref } from "./ErrorText";
import { useClerkStalled, useNoSwUser } from "./hooks";
import { OAuthButtons } from "./OAuthButtons";
import { AuthInput, PasswordField } from "./PasswordField";


export type SignUpFormProps = {
  returnPath: string | null;
  /** `unsafeMetadata` from the allowlisted `?source` and `?plan` (lib/auth/signup-source.ts). */
  metadata: SignUpMetadata;
  initialEmail: string;
  /** "7 days free, then $5 a month or $50 a year. …" from the billing constants. */
  priceLine: string;
  /** "Use a different email" came back here. */
  changeEmail: boolean;
  /** /sign-up/verify was opened with no sign-up in this browser (plan S13 edge case). */
  verifyMissing: boolean;
  demo?: { state: SignUpState };
  /** The verify step (the dev gallery's live mode points it at its own verify page). */
  verifyPath?: string;
};

const DEMO_ERRORS: Partial<Record<SignUpState, MappedClerkError>> = {
  email_taken: mapClerkError({ errors: [{ code: "form_identifier_exists" }] }, "sign-up"),
  weak_password: mapClerkError({ errors: [{ code: "form_password_pwned" }] }, "sign-up"),
};

type FieldErrors = { email?: string; password?: string };

export function SignUpForm({
  returnPath,
  metadata,
  initialEmail,
  priceLine,
  changeEmail,
  verifyMissing,
  demo,
  verifyPath = "/sign-up/verify",
}: SignUpFormProps) {
  const router = useRouter();
  // Clerk Core 3: the sign-up resource has no `isLoaded`; useAuth() re-renders once clerk-js has loaded.
  const { signUp } = useSignUp();
  const { isLoaded } = useAuth();
  const clerk = useClerk();
  const stalled = useClerkStalled(isLoaded || !!demo);
  const [email, setEmail] = useState(initialEmail || (demo && demo.state !== "empty_fields" ? "knightowl88@gmail.com" : ""));
  const [password, setPassword] = useState(demo?.state === "weak_password" ? "password" : demo && demo.state !== "empty_fields" ? "correct-horse" : "");
  const [phase, setPhase] = useState<"idle" | "loading" | "oauth">(
    demo?.state === "loading" ? "loading" : demo?.state === "oauth_loading" ? "oauth" : "idle",
  );
  const [oauthStrategy, setOauthStrategy] = useState<OAuthStrategy | null>(demo?.state === "oauth_loading" ? "oauth_google" : null);
  const [error, setError] = useState<MappedClerkError | null>(demo ? (DEMO_ERRORS[demo.state] ?? null) : null);
  const [local, setLocal] = useState<FieldErrors>(
    demo?.state === "empty_fields" ? { email: AUTH_COPY.emptyEmail, password: AUTH_COPY.emptyPassword } : {},
  );
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  useNoSwUser();

  const sourceKind = signupSourceKind(metadata.signupSource);
  const planKind = metadata.planIntent ?? "none";
  useEffect(() => {
    if (demo) return;
    trackAuth("auth_signup_viewed", { source: sourceKind, plan: planKind, form: "custom" });
  }, [demo, sourceKind, planKind]);

  const busy = phase !== "idle";
  const validate = (which: "blur-email" | "blur-password" | "submit"): FieldErrors => {
    const next: FieldErrors = { ...local };
    if (which === "submit" || which === "blur-email") next.email = which === "submit" && !email.trim() ? AUTH_COPY.emptyEmail : undefined;
    if (which === "submit" || which === "blur-password") {
      next.password =
        which === "submit" && !password
          ? AUTH_COPY.emptyPassword
          : password && password.length < PASSWORD_MIN
            ? AUTH_COPY.weakPassword
            : undefined;
    }
    setLocal(next);
    return next;
  };

  const fail = (e: MappedClerkError) => {
    trackAuth("auth_signup_failed", { code: e.code });
    setError(e);
    requestAnimationFrame(() => (e.field === "password" ? passwordRef : emailRef).current?.focus());
  };

  const onSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    if (demo || busy) return;
    setError(null);
    const v = validate("submit");
    if (v.email || v.password) {
      (v.email ? emailRef : passwordRef).current?.focus();
      if (!v.email && v.password === AUTH_COPY.weakPassword) trackAuth("auth_signup_failed", { code: "form_password_length_too_short" });
      return;
    }
    if (!isLoaded) return fail(clerkUnavailable("sign-up").error);
    setPhase("loading");
    trackAuth("auth_signup_started", { method: "password" });
    const out =
      changeEmail && hasPendingEmailVerification(signUp)
        ? await changeSignUpEmail(signUp, { emailAddress: email.trim(), password })
        : await signUpWithPassword(signUp, { emailAddress: email.trim(), password, unsafeMetadata: metadata });
    if (out.kind === "verify") {
      router.push(authHref(verifyPath, { redirect_url: returnPath }));
      return;
    }
    setPhase("idle");
    fail(out.error);
  };

  const onOAuth = async (strategy: OAuthStrategy) => {
    if (demo || busy) return;
    if (!isLoaded) return fail(clerkUnavailable("sign-up").error);
    setError(null);
    setOauthStrategy(strategy);
    setPhase("oauth");
    trackAuth("auth_signup_started", { method: strategy === "oauth_apple" ? "apple" : "google" });
    const err = await signUpWithOAuth(clerk, {
      strategy,
      returnPath,
      complete: authHref("/onboarding", { redirect_url: returnPath }),
      unsafeMetadata: metadata,
    });
    if (err) {
      setPhase("idle");
      setOauthStrategy(null);
      fail(err.error);
    }
  };

  const fieldError = (field: "email" | "password") =>
    local[field] ?? (error?.field === field ? <ErrorText error={error} email={email} returnPath={returnPath} /> : undefined);
  const banner = error?.banner ? error.message : stalled ? AUTH_COPY.service : null;
  const passwordError = fieldError("password");

  return (
    <form className="auth-form" aria-labelledby="su-h" noValidate onSubmit={onSubmit} data-testid="sign-up-form" data-state={demo?.state}>
      <div className="flex flex-col gap-1.5">
        <h1 id="su-h" className="auth-h1">
          Create Your Account
        </h1>
        <p className="m-0 text-cb-text-soft" data-testid="auth-price-line">
          {priceLine}
        </p>
        <div className="auth-phone-only">
          <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0 text-ui">
            {SIGN_UP_CHECKS.map((c) => (
              <li key={c} className="flex items-start gap-2">
                <Check aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
                <span>{c}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {verifyMissing ? (
        <AuthBanner tone="info" role="status" data-testid="auth-verify-missing">
          Open the link on the device you signed up on, or{" "}
          <Link href={authHref("/sign-in", { redirect_url: returnPath })} prefetch={false} className="text-cb-text underline">
            sign in
          </Link>
          .
        </AuthBanner>
      ) : null}
      {banner ? (
        <AuthBanner
          tone={error?.state === "rate_limited" ? "warn" : "bad"}
          role="alert"
          data-testid="auth-service-banner"
          action={
            stalled && !error ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => window.location.reload()}>
                Retry
              </Button>
            ) : undefined
          }
        >
          {banner}
        </AuthBanner>
      ) : null}

      <OAuthButtons loading={phase === "oauth" ? oauthStrategy : null} disabled={busy} onStart={onOAuth} />
      <div className="auth-or">or with email</div>

      <Field id="su-email" label="Email" error={fieldError("email")}>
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
          onChange={(e) => setEmail(e.target.value)}
          onBlur={() => validate("blur-email")}
        />
      </Field>
      <PasswordField
        id="su-password"
        label="Password"
        value={password}
        onChange={setPassword}
        onBlur={() => validate("blur-password")}
        autoComplete="new-password"
        hint={passwordError ? undefined : "8 or more characters."}
        error={passwordError}
        disabled={busy}
        inputRef={passwordRef}
      />
      <div id="clerk-captcha" />
      <Button
        type="submit"
        variant="primary"
        block
        className="auth-btn"
        loading={phase === "loading"}
        loadingLabel="Creating account…"
        disabled={phase === "oauth"}
        data-testid="auth-submit"
      >
        Create Account
      </Button>
      <p className="m-0 text-xs leading-[1.4] text-cb-text-soft">
        By continuing you agree to the{" "}
        <Link href="/terms" className="tap-target text-cb-text underline" prefetch={false}>
          Terms
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="tap-target text-cb-text underline" prefetch={false}>
          Privacy Policy
        </Link>
        .
      </p>
      <p className="m-0 text-center text-sm">
        Already have an account?{" "}
        <Link href={authHref("/sign-in", { redirect_url: returnPath })} className="tap-target font-medium text-cb-text" prefetch={false}>
          Sign in
        </Link>
      </p>
    </form>
  );
}
