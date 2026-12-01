// The custom Clerk flows behind one wrapper (phase-11 plan D4, S11–S15, §5.3 "Sign in with a return target"; owner
// WP-C). The form components call these with the resources of `useSignIn()` / `useSignUp()`; every Clerk call of the
// v3 auth pages goes through here, and every thrown error comes back mapped by lib/auth/clerk-errors.ts (never
// rethrown, never logged with the identifier). Passwords and codes go browser → Clerk FAPI only.
//
// After every `setActive()` the service worker is told "no current user" (`postSwUser(null)`, lib/pwa/sw-user.ts): the
// per-user page cache must not serve the previous account; the (app) layout posts the real ref on its next boot.
import type { useSignIn, useSignUp } from "@clerk/nextjs";
import { withSentry } from "@/lib/sentry/lazy";
import { postSwUser } from "@/lib/pwa/sw-user";
import { markConsentSyncPending } from "@/lib/consent/sync-pending";
import { CLERK_UNAVAILABLE, mapClerkError, type AuthScreen, type MappedClerkError } from "./clerk-errors";

/** clerk-js not loaded after this long → the service banner (an ad blocker on the FAPI host, plan S11). */
export const CLERK_LOAD_TIMEOUT_MS = 8_000;
/** Client resend cooldown for email codes (plan S13, S14). */
export const RESEND_COOLDOWN_SEC = 60;
/** Client password floor (plan S12 "8 or more characters"); Clerk enforces its own rules too. */
export const PASSWORD_MIN = 8;
/** The SSO callback route (plan S15). */
export const SSO_CALLBACK_PATH = "/sso-callback";

type SignInHook = ReturnType<typeof useSignIn>;
type SignUpHook = ReturnType<typeof useSignUp>;
export type SignInResource = NonNullable<SignInHook["signIn"]>;
export type SignUpResource = NonNullable<SignUpHook["signUp"]>;
export type SetActive = NonNullable<SignInHook["setActive"]>;

export type FlowError = { kind: "error"; error: MappedClerkError };

/** Activates a session, then tells the service worker there is no current user until the app boots. */
export async function activateSession(setActive: SetActive, sessionId: string): Promise<void> {
  await setActive({ session: sessionId });
  postSwUser(null);
}

/** Sentry breadcrumb for an unexpected error: the code only, never the identifier (plan §8.4 last row). */
export function noteAuthError(screen: AuthScreen, error: MappedClerkError): void {
  if (error.banner !== "service") return;
  withSentry((sentry) => sentry.addBreadcrumb({ category: "auth", level: "warning", message: `${screen}:${error.code}` }));
}

function fail(err: unknown, screen: AuthScreen): FlowError {
  const error = mapClerkError(err, screen);
  noteAuthError(screen, error);
  return { kind: "error", error };
}

/** The error the forms show when clerk-js never loaded. */
export function clerkUnavailable(screen: AuthScreen): FlowError {
  return fail({ code: CLERK_UNAVAILABLE }, screen);
}

// ── Sign in (S11) ───────────────────────────────────────────────────────────────────────────────────────────────────

export type SignInOutcome =
  /** Signed in (or already signed in): navigate to the target. */
  | { kind: "complete" }
  /** A step we do not design (second factor, client trust): the prebuilt page at `/sign-in/<step>`. */
  | { kind: "continue"; step: "factor-one" | "factor-two" }
  | FlowError;

export async function signInWithPassword(
  signIn: SignInResource,
  setActive: SetActive,
  input: { identifier: string; password: string },
): Promise<SignInOutcome> {
  // A cookie choice made while signed out goes to the account once this flow signs in (SignInCompletion, FIX-1).
  markConsentSyncPending();
  try {
    const res = await signIn.create({ identifier: input.identifier, password: input.password });
    if (res.status === "complete" && res.createdSessionId) {
      await activateSession(setActive, res.createdSessionId);
      return { kind: "complete" };
    }
    if (res.status === "needs_second_factor" || (res.status as string) === "needs_client_trust") {
      // Clerk's Client Trust (a new device) asks for an email code; the prebuilt step only shows the code field, so
      // the code is sent here first (the prebuilt "Resend" works as usual).
      // (@clerk/types 4.95 does not list email_code as a second factor yet; clerk-js sends it for Client Trust.)
      const factors = (res.supportedSecondFactors ?? []) as ReadonlyArray<{ strategy: string; emailAddressId?: string }>;
      const emailCode = factors.find((f) => f.strategy === "email_code" && f.emailAddressId);
      if (emailCode?.emailAddressId) {
        const prepare = res.prepareSecondFactor.bind(res) as unknown as (p: { strategy: "email_code"; emailAddressId: string }) => Promise<unknown>;
        await prepare({ strategy: "email_code", emailAddressId: emailCode.emailAddressId });
      }
      return { kind: "continue", step: "factor-two" };
    }
    return { kind: "continue", step: "factor-one" };
  } catch (err) {
    const out = fail(err, "sign-in");
    return out.error.navigate ? { kind: "complete" } : out;
  }
}

export type OAuthStrategy = "oauth_google" | "oauth_apple";

/** The SSO callback URL, carrying the return path for the cancelled case (plan S15). */
export function ssoCallbackUrl(returnPath: string | null): string {
  return returnPath ? `${SSO_CALLBACK_PATH}?redirect_url=${encodeURIComponent(returnPath)}` : SSO_CALLBACK_PATH;
}

/** Google / Apple from the sign-in page: a full-page redirect (resolves only on error). */
export async function signInWithOAuth(
  signIn: SignInResource,
  input: { strategy: OAuthStrategy; returnPath: string | null; complete: string },
): Promise<FlowError | null> {
  // A cookie choice made while signed out goes to the account once this flow signs in (SignInCompletion, FIX-1).
  markConsentSyncPending();
  try {
    await signIn.authenticateWithRedirect({
      strategy: input.strategy,
      redirectUrl: ssoCallbackUrl(input.returnPath),
      redirectUrlComplete: input.complete,
    });
    return null;
  } catch (err) {
    return fail(err, "sign-in");
  }
}

// ── Sign up (S12) and verify (S13) ──────────────────────────────────────────────────────────────────────────────────

export type SignUpMetadata = { signupSource: string | null; planIntent: "monthly" | "yearly" | null; v: 1 };

export async function signUpWithPassword(
  signUp: SignUpResource,
  input: { emailAddress: string; password: string; unsafeMetadata: SignUpMetadata },
): Promise<{ kind: "verify" } | FlowError> {
  // A cookie choice made while signed out goes to the account once this flow signs in (SignInCompletion, FIX-1).
  markConsentSyncPending();
  try {
    await signUp.create({ emailAddress: input.emailAddress, password: input.password, unsafeMetadata: input.unsafeMetadata });
    await signUp.prepareEmailAddressVerification({ strategy: "email_code" });
    return { kind: "verify" };
  } catch (err) {
    return fail(err, "sign-up");
  }
}

/** Google / Apple from the sign-up page (OAuth emails are verified: S13 is skipped, onboarding next). */
export async function signUpWithOAuth(
  signUp: SignUpResource,
  input: { strategy: OAuthStrategy; returnPath: string | null; complete: string; unsafeMetadata: SignUpMetadata },
): Promise<FlowError | null> {
  // A cookie choice made while signed out goes to the account once this flow signs in (SignInCompletion, FIX-1).
  markConsentSyncPending();
  try {
    await signUp.authenticateWithRedirect({
      strategy: input.strategy,
      redirectUrl: ssoCallbackUrl(input.returnPath),
      redirectUrlComplete: input.complete,
      unsafeMetadata: input.unsafeMetadata,
    });
    return null;
  } catch (err) {
    return fail(err, "sign-up");
  }
}

/** True when this browser has a sign-up waiting for its email code (plan S13 "requires an in-progress signUp"). */
export function hasPendingEmailVerification(signUp: SignUpResource | undefined | null): boolean {
  return !!signUp && !!signUp.id && (signUp.unverifiedFields ?? []).includes("email_address");
}

export async function verifyEmailCode(
  signUp: SignUpResource,
  setActive: SetActive,
  code: string,
): Promise<{ kind: "complete" } | { kind: "pending" } | FlowError> {
  try {
    const res = await signUp.attemptEmailAddressVerification({ code });
    if (res.status === "complete" && res.createdSessionId) {
      await activateSession(setActive, res.createdSessionId);
      return { kind: "complete" };
    }
    return { kind: "pending" };
  } catch (err) {
    return fail(err, "verify");
  }
}

export async function resendEmailCode(signUp: SignUpResource): Promise<FlowError | null> {
  try {
    await signUp.prepareEmailAddressVerification({ strategy: "email_code" });
    return null;
  } catch (err) {
    return fail(err, "verify");
  }
}

/** "Use a different email": the next create on this sign-up updates the address instead (plan S13). */
export async function changeSignUpEmail(
  signUp: SignUpResource,
  input: { emailAddress: string; password?: string },
): Promise<{ kind: "verify" } | FlowError> {
  try {
    await signUp.update(input.password ? { emailAddress: input.emailAddress, password: input.password } : { emailAddress: input.emailAddress });
    await signUp.prepareEmailAddressVerification({ strategy: "email_code" });
    return { kind: "verify" };
  } catch (err) {
    return fail(err, "sign-up");
  }
}

// ── Reset password (S14) ────────────────────────────────────────────────────────────────────────────────────────────

export async function sendResetCode(signIn: SignInResource, identifier: string): Promise<FlowError | null> {
  try {
    await signIn.create({ strategy: "reset_password_email_code", identifier });
    return null;
  } catch (err) {
    return fail(err, "reset");
  }
}

/**
 * Code, then the new password with `signOutOfOtherSessions` (plan §11 "Session after reset"): the code is checked
 * first (status `needs_new_password`), so a reset always signs the other devices out. Returns the new session id,
 * activated later by "Continue".
 */
export async function resetWithCode(
  signIn: SignInResource,
  input: { code: string; password: string },
): Promise<{ kind: "done"; sessionId: string | null } | FlowError> {
  try {
    // A code already accepted (the password was refused as weak) is not attempted twice.
    let res =
      signIn.status === "needs_new_password"
        ? signIn
        : await signIn.attemptFirstFactor({ strategy: "reset_password_email_code", code: input.code });
    if (res.status === "needs_new_password") {
      res = await res.resetPassword({ password: input.password, signOutOfOtherSessions: true });
    }
    if (res.status === "complete") return { kind: "done", sessionId: res.createdSessionId ?? null };
    return fail({ errors: [{ code: `reset_${res.status ?? "incomplete"}` }] }, "reset");
  } catch (err) {
    return fail(err, "reset");
  }
}
