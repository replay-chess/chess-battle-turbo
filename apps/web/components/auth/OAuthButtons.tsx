"use client";

// OAuth buttons (phase-11 plan S11, S12): Google always; Apple only when NEXT_PUBLIC_AUTH_APPLE=on (owner question Q4,
// default off). One spinner on the button that started the redirect; every button is disabled while busy.
import { Button } from "@/components/ui/button";
import type { OAuthStrategy } from "@/lib/auth/clerk-flows";

export const APPLE_ENABLED = process.env.NEXT_PUBLIC_AUTH_APPLE === "on";

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3zM12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22zM6.4 14a6 6 0 0 1 0-3.9V7.5H3.1a10 10 0 0 0 0 9zM12 6c1.5 0 2.8.5 3.8 1.5l2.9-2.9A10 10 0 0 0 3.1 7.5L6.4 10C7.2 7.8 9.4 6 12 6z"
      />
    </svg>
  );
}

function AppleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M16.4 12.6c0-2.4 2-3.5 2-3.6-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.2-2.8.8-3.5.8s-1.8-.8-3-.8a4.5 4.5 0 0 0-3.8 2.3c-1.6 2.8-.4 7 1.2 9.3.8 1.1 1.7 2.4 2.9 2.3 1.2 0 1.6-.7 3-.7s1.8.7 3 .7c1.3 0 2.1-1.1 2.8-2.3a10 10 0 0 0 1.3-2.6s-2.5-1-2.5-3.6zM14.2 5.6c.6-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.1 1.8-1 2.9 1 .1 2.1-.6 2.8-1.4z"
      />
    </svg>
  );
}

export type OAuthButtonsProps = {
  /** The strategy whose redirect is starting (spinner), or null. */
  loading: OAuthStrategy | null;
  disabled: boolean;
  onStart: (strategy: OAuthStrategy) => void;
  /** Focus target for "This account uses Google" (plan S11 `strategy_for_user_invalid`). */
  googleRef?: React.Ref<HTMLButtonElement>;
};

export function OAuthButtons({ loading, disabled, onStart, googleRef }: OAuthButtonsProps) {
  return (
    <div className="auth-oauth" data-testid="auth-oauth">
      <Button
        ref={googleRef}
        type="button"
        variant="secondary"
        className="auth-btn"
        disabled={disabled}
        loading={loading === "oauth_google"}
        iconStart={<GoogleIcon />}
        data-testid="auth-google"
        onClick={() => onStart("oauth_google")}
      >
        Google
      </Button>
      {APPLE_ENABLED ? (
        <Button
          type="button"
          variant="secondary"
          className="auth-btn"
          disabled={disabled}
          loading={loading === "oauth_apple"}
          iconStart={<AppleIcon />}
          data-testid="auth-apple"
          onClick={() => onStart("oauth_apple")}
        >
          Apple
        </Button>
      ) : null}
    </div>
  );
}
