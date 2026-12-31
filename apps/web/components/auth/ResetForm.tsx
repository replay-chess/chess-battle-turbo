"use client";

// Reset password (phase-11 plan S14, §8.4, §11 "Session after reset"; DR/V3ResetPassword). States: default, sending,
// unknown_email (step 1); sent, saving (step 2: focus moves to its h1); done. Step 1 → `signIn.create({ identifier })`
// + `resetPasswordEmailCode.sendCode()`; step 2 → the code, then `resetPasswordEmailCode.submitPassword({ password,
// signOutOfOtherSessions: true })`; done → "Continue" finalizes the new session → redirect_url ?? /home. A Google-only
// account gets "This account signs in with Google. No password to reset." and the Google button.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth, useClerk, useSignIn } from "@clerk/nextjs";
import { Check, ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { trackAuth } from "@/lib/analytics/auth-events";
import { AUTH_COPY, formatCountdown, mapClerkError, type MappedClerkError } from "@/lib/auth/clerk-errors";
import {
  PASSWORD_MIN,
  RESEND_COOLDOWN_SEC,
  clerkUnavailable,
  finalizeSignIn,
  resetWithCode,
  sendResetCode,
  signInWithOAuth,
  type OAuthStrategy,
} from "@/lib/auth/clerk-flows";
import { MKT_LABEL } from "@/components/marketing/styles";
import { AuthBanner } from "./AuthBanner";
import type { ResetState } from "./states";
import { ErrorText, authHref } from "./ErrorText";
import { useClerkStalled, useCountdown, useNoSwUser } from "./hooks";
import { OAuthButtons } from "./OAuthButtons";
import { AuthInput, PasswordField } from "./PasswordField";


export type ResetFormProps = {
  returnPath: string | null;
  initialEmail: string;
  demo?: { state: ResetState };
};

type Step = "email" | "code" | "done";

const stepOf = (state: ResetState | undefined): Step =>
  state === "sent" || state === "saving" ? "code" : state === "done" ? "done" : "email";

export function ResetForm({ returnPath, initialEmail, demo }: ResetFormProps) {
  const router = useRouter();
  // Clerk Core 3: the sign-in resource has no `isLoaded`; useAuth() re-renders once clerk-js has loaded.
  const { signIn } = useSignIn();
  const { isLoaded } = useAuth();
  const clerk = useClerk();
  const stalled = useClerkStalled(isLoaded || !!demo);
  const [step, setStep] = useState<Step>(stepOf(demo?.state));
  const [email, setEmail] = useState(initialEmail || (demo ? "knightowl88@gmail.com" : ""));
  const [code, setCode] = useState(demo && demo.state !== "default" && demo.state !== "unknown_email" ? "482915" : "");
  const [password, setPassword] = useState(demo?.state === "saving" ? "correct-horse" : "");
  const [phase, setPhase] = useState<"idle" | "sending" | "saving" | "continuing" | "oauth">(
    demo?.state === "sending" ? "sending" : demo?.state === "saving" ? "saving" : "idle",
  );
  const [error, setError] = useState<MappedClerkError | null>(
    demo?.state === "unknown_email" ? mapClerkError({ errors: [{ code: "form_identifier_not_found" }] }, "reset") : null,
  );
  const [local, setLocal] = useState<{ email?: string; code?: string; password?: string }>({});
  const [sessionId, setSessionId] = useState<string | null>(null);
  const cooldown = useCountdown();
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  useNoSwUser();

  useEffect(() => {
    if (!demo && step !== "email") stepHeading.current?.focus();
  }, [step, demo]);

  const busy = phase !== "idle" || error?.state === "rate_limited";
  const destination = returnPath ?? "/home";

  const fail = (e: MappedClerkError) => {
    trackAuth("auth_reset_failed", { code: e.code });
    setError(e);
    const ref = e.field === "code" ? codeRef : e.field === "password" ? passwordRef : e.field === "email" ? emailRef : null;
    requestAnimationFrame(() => ref?.current?.focus());
  };

  const send = async (again = false) => {
    if (demo || (phase !== "idle" && !again)) return;
    if (!email.trim()) {
      setLocal({ email: AUTH_COPY.emptyEmail });
      emailRef.current?.focus();
      return;
    }
    if (!isLoaded) return fail(clerkUnavailable("reset").error);
    setLocal({});
    setError(null);
    setPhase("sending");
    if (!again) trackAuth("auth_reset_started", {});
    const err = await sendResetCode(signIn, email.trim());
    setPhase("idle");
    if (err) return fail(err.error);
    trackAuth("auth_reset_code_sent", {});
    cooldown.start(RESEND_COOLDOWN_SEC);
    setStep("code");
  };

  const save = async () => {
    if (demo || phase !== "idle") return;
    const next = {
      code: code.trim() ? undefined : "Enter the code from the email.",
      password: !password ? AUTH_COPY.emptyPassword : password.length < PASSWORD_MIN ? AUTH_COPY.weakPassword : undefined,
    };
    setLocal(next);
    if (next.code || next.password) {
      (next.code ? codeRef : passwordRef).current?.focus();
      return;
    }
    if (!isLoaded) return fail(clerkUnavailable("reset").error);
    setError(null);
    setPhase("saving");
    const out = await resetWithCode(signIn, { code: code.trim(), password });
    setPhase("idle");
    if (out.kind === "error") return fail(out.error);
    trackAuth("auth_reset_completed", {});
    setSessionId(out.sessionId);
    setStep("done");
  };

  const onContinue = async () => {
    if (demo) return;
    setPhase("continuing");
    if (sessionId) {
      try {
        await finalizeSignIn(signIn);
      } catch {
        router.replace(authHref("/sign-in", { redirect_url: returnPath }));
        return;
      }
    }
    router.replace(destination);
  };

  const onOAuth = async (strategy: OAuthStrategy) => {
    if (demo || !isLoaded) return;
    setPhase("oauth");
    const err = await signInWithOAuth(clerk, { strategy, returnPath, complete: destination });
    if (err) {
      setPhase("idle");
      fail(err.error);
    }
  };

  const fieldError = (field: "email" | "code" | "password") =>
    local[field] ?? (error?.field === field ? <ErrorText error={error} email={email} returnPath={returnPath} /> : undefined);
  const banner = error?.banner ? error.message : stalled ? AUTH_COPY.service : null;

  return (
    <form
      className="auth-form"
      aria-labelledby="rp-h"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (step === "email") void send();
        else if (step === "code") void save();
        else void onContinue();
      }}
      data-testid="reset-form"
      data-state={demo?.state}
      data-step={step}
    >
      {step !== "done" ? (
        <Link
          href={authHref("/sign-in", { redirect_url: returnPath })}
          className={`${MKT_LABEL} tap-target inline-flex min-h-8 items-center gap-1 self-start text-cb-text no-underline`}
          prefetch={false}
        >
          <ChevronLeft aria-hidden="true" className="size-3.5" />
          Back to sign in
        </Link>
      ) : null}

      {banner ? (
        <AuthBanner tone={error?.state === "rate_limited" ? "warn" : "bad"} role="alert" data-testid="auth-service-banner">
          {banner}
        </AuthBanner>
      ) : null}

      {step === "email" ? (
        <>
          <div className="flex flex-col gap-1.5">
            <h1 id="rp-h" className="auth-h1">
              Reset Password
            </h1>
            <p className="m-0 text-cb-text-soft">Enter the email you signed up with. We&apos;ll send a code.</p>
          </div>
          <Field id="rp-email" label="Email" error={fieldError("email")}>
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
            />
          </Field>
          {error?.oauthOnly ? <OAuthButtons loading={phase === "oauth" ? "oauth_google" : null} disabled={busy} onStart={onOAuth} /> : null}
          <Button type="submit" variant="primary" block className="auth-btn" loading={phase === "sending"} loadingLabel="Sending code…" data-testid="auth-submit">
            Send Code
          </Button>
        </>
      ) : null}

      {step === "code" ? (
        <>
          <div className="flex flex-col gap-1.5">
            <h1 id="rp-h" ref={stepHeading} tabIndex={-1} className="auth-h1 outline-none">
              Choose a New Password
            </h1>
            <p className="m-0 text-cb-text-soft">
              Code sent to <span className="font-medium text-cb-text">{email.trim()}</span>.
            </p>
          </div>
          <Field id="rp-code" label="Code from the email" error={fieldError("code")}>
            <AuthInput
              inputRef={codeRef}
              className="font-mono tracking-[0.3em]"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              disabled={busy}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            />
          </Field>
          <PasswordField
            id="rp-password"
            label="New password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            hint="8 or more characters."
            error={fieldError("password")}
            disabled={busy}
            inputRef={passwordRef}
          />
          <Button type="submit" variant="primary" block className="auth-btn" loading={phase === "saving"} loadingLabel="Saving…" data-testid="auth-submit">
            Reset Password
          </Button>
          {cooldown.left > 0 ? (
            <span role="status" className="text-xs text-cb-text-soft" data-testid="auth-resend-status">
              Code sent. Send again in{" "}
              <span className="font-mono" aria-live="off">
                {formatCountdown(cooldown.left)}
              </span>
            </span>
          ) : (
            <Button type="button" variant="text" className="self-start" disabled={busy} onClick={() => void send(true)} data-testid="auth-resend">
              Didn&apos;t get it? Send again
            </Button>
          )}
        </>
      ) : null}

      {step === "done" ? (
        <>
          <span className="inline-flex items-center gap-1 self-start border border-cb-good/45 px-1.5 py-0.5 font-mono text-[0.625rem] font-medium uppercase tracking-[0.12em] text-cb-good">
            <Check aria-hidden="true" className="size-3" />
            Password changed
          </span>
          <h1 id="rp-h" ref={stepHeading} tabIndex={-1} className="auth-h1 outline-none">
            You&apos;re all set.
          </h1>
          <p className="m-0 text-cb-text-soft">You&apos;re signed in. Other devices have been signed out.</p>
          <Button type="submit" variant="primary" block className="auth-btn" loading={phase === "continuing"} data-testid="auth-continue">
            Continue
          </Button>
        </>
      ) : null}
    </form>
  );
}
