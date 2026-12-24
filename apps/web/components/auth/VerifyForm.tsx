"use client";

// Verify email (phase-11 plan S13, §8.4; DR/V3VerifyEmail). States: default, verifying, wrong_code, expired,
// resend_cooldown (+ the rate-limit banner for too many attempts). Needs a sign-up in progress in this browser whose
// email is unverified, else → /sign-up?verify=missing ("Open the link on the device you signed up on, or sign in").
// The sixth digit (typed or pasted) submits → `signUp.verifications.verifyEmailCode({ code })` → finalize →
// /onboarding?redirect_url=<r>.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth, useSignUp } from "@clerk/nextjs";
import { Mail, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { trackAuth } from "@/lib/analytics/auth-events";
import { AUTH_COPY, formatCountdown, mapClerkError, type MappedClerkError } from "@/lib/auth/clerk-errors";
import {
  RESEND_COOLDOWN_SEC,
  clerkUnavailable,
  hasPendingEmailVerification,
  resendEmailCode,
  verifyEmailCode,
} from "@/lib/auth/clerk-flows";
import { normalisePlanIntent, signupSourceFromMetadata, signupSourceKind } from "@/lib/auth/signup-source";
import { AuthBanner } from "./AuthBanner";
import type { VerifyState } from "./states";
import { authHref } from "./ErrorText";
import { useClerkStalled, useCountdown, useNoSwUser } from "./hooks";
import { OTP_LENGTH, OtpInput } from "./OtpInput";


export type VerifyFormProps = {
  returnPath: string | null;
  demo?: { state: VerifyState; email?: string };
  /** Where a visitor with no sign-up in progress goes (the dev gallery's live mode keeps it in the gallery). */
  signUpPath?: string;
};

const DEMO_ERRORS: Partial<Record<VerifyState, MappedClerkError>> = {
  wrong_code: mapClerkError({ errors: [{ code: "form_code_incorrect" }] }, "verify"),
  expired: mapClerkError({ errors: [{ code: "verification_expired" }] }, "verify"),
};

const VERIFY_FAILURE = { form_code_incorrect: "incorrect", verification_expired: "expired", verification_failed: "too_many" } as const;

export function VerifyForm({ returnPath, demo, signUpPath = "/sign-up" }: VerifyFormProps) {
  const router = useRouter();
  // Clerk Core 3: the sign-up resource has no `isLoaded`; useAuth() re-renders once clerk-js has loaded.
  const { signUp } = useSignUp();
  const { isLoaded } = useAuth();
  const stalled = useClerkStalled(isLoaded || !!demo);
  const [code, setCode] = useState(demo && demo.state !== "default" && demo.state !== "resend_cooldown" ? "482915" : "");
  const [verifying, setVerifying] = useState(demo?.state === "verifying");
  const [error, setError] = useState<MappedClerkError | null>(demo ? (DEMO_ERRORS[demo.state] ?? null) : null);
  const cooldown = useCountdown();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useNoSwUser();

  const pending = demo ? true : hasPendingEmailVerification(signUp);
  // One view per page: Clerk's signUp object changes with every attempt and resend, which re-runs this effect.
  const viewed = useRef(false);
  useEffect(() => {
    if (demo || !isLoaded) return;
    if (!hasPendingEmailVerification(signUp)) {
      router.replace(authHref(signUpPath, { verify: "missing", redirect_url: returnPath }));
      return;
    }
    if (viewed.current) return;
    viewed.current = true;
    trackAuth("auth_verify_viewed", {});
  }, [demo, isLoaded, signUp, router, returnPath, signUpPath]);

  const emailAddress = demo ? (demo.email ?? "knightowl88@gmail.com") : (signUp?.emailAddress ?? "");
  const cooling = demo?.state === "resend_cooldown" || cooldown.left > 0;
  const coolLeft = demo?.state === "resend_cooldown" ? 59 : cooldown.left;
  const expired = error?.state === "expired";
  const rateLimited = error?.state === "rate_limited";
  const busy = verifying || rateLimited;

  const submit = async (value: string) => {
    if (demo || verifying || expired) return;
    if (value.length !== OTP_LENGTH) return;
    if (!isLoaded) {
      setError(clerkUnavailable("verify").error);
      return;
    }
    setError(null);
    setVerifying(true);
    const out = await verifyEmailCode(signUp, value);
    if (out.kind === "complete") {
      const md = signUp.unsafeMetadata as Record<string, unknown> | undefined;
      trackAuth("auth_verify_completed", {});
      trackAuth("auth_signup_completed", {
        method: "password",
        source: signupSourceKind(signupSourceFromMetadata(md)),
        plan: normalisePlanIntent(md?.planIntent) ?? "none",
      });
      router.replace(authHref("/onboarding", { redirect_url: returnPath }));
      return;
    }
    setVerifying(false);
    if (out.kind === "error") {
      const failure = VERIFY_FAILURE[out.error.code as keyof typeof VERIFY_FAILURE];
      if (failure) trackAuth("auth_verify_failed", { code: failure });
      setError(out.error);
      setCode("");
    }
  };

  const resend = async () => {
    if (demo || cooling) return;
    if (!isLoaded) {
      setError(clerkUnavailable("verify").error);
      return;
    }
    const err = await resendEmailCode(signUp);
    if (err) {
      setError(err.error);
      return;
    }
    trackAuth("auth_verify_resent", {});
    setError(null);
    setCode("");
    cooldown.start(RESEND_COOLDOWN_SEC);
    headingRef.current?.focus();
  };

  const codeError = error?.field === "code" ? error.message : null;
  const banner = rateLimited ? error?.message : error?.banner === "service" ? error.message : stalled ? AUTH_COPY.service : null;

  return (
    <form
      className="auth-form"
      aria-labelledby="ve-h"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit(code);
      }}
      data-testid="verify-form"
      data-state={demo?.state}
    >
      <span className="flex size-12 items-center justify-center border border-cb-border-strong bg-cb-surface" aria-hidden="true">
        <Mail className="size-[22px]" strokeWidth={1.75} />
      </span>
      <div className="flex flex-col gap-1.5">
        <h1 id="ve-h" ref={headingRef} tabIndex={-1} className="auth-h1 outline-none">
          Check Your Email
        </h1>
        <p className="m-0 text-cb-text-soft">
          We sent a 6-digit code to <span className="font-medium text-cb-text">{pending ? emailAddress : "your email"}</span>. It expires in 10
          minutes.
        </p>
      </div>
      {banner ? (
        <AuthBanner tone={rateLimited ? "warn" : "bad"} role="alert" data-testid={rateLimited ? "auth-rate-limited" : "auth-service-banner"}>
          {banner}
        </AuthBanner>
      ) : null}
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 text-ui font-medium">Verification code</legend>
        <OtpInput
          value={code}
          onChange={(v) => {
            setCode(v);
            if (error && !expired && !rateLimited) setError(null);
          }}
          onComplete={(v) => void submit(v)}
          onEnter={() => void submit(code)}
          invalid={!!codeError}
          disabled={busy}
          describedBy={codeError ? "ve-code-error" : undefined}
        />
        {codeError ? (
          <p id="ve-code-error" role="alert" className="m-0 flex items-start gap-1.5 text-ui leading-[1.4] text-cb-bad">
            <TriangleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            <span data-testid="auth-code-error">{codeError}</span>
          </p>
        ) : null}
      </fieldset>
      <Button
        type="submit"
        variant="primary"
        block
        className="auth-btn"
        loading={verifying}
        loadingLabel="Verifying…"
        aria-disabled={expired || undefined}
        disabled={rateLimited}
        data-testid="auth-submit"
      >
        Verify
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {cooling ? (
          <span role="status" className="text-xs text-cb-text-soft" data-testid="auth-resend-status">
            Code sent. Resend in{" "}
            <span className="font-mono" aria-live="off">
              {formatCountdown(coolLeft)}
            </span>
          </span>
        ) : (
          <Button type="button" variant="text" onClick={() => void resend()} data-testid="auth-resend">
            Resend code
          </Button>
        )}
        <Link
          href={authHref("/sign-up", { email: emailAddress || null, change: "1", redirect_url: returnPath })}
          className="tap-target text-ui text-cb-text underline decoration-current/25 underline-offset-3"
          prefetch={false}
        >
          Use a different email
        </Link>
      </div>
    </form>
  );
}
