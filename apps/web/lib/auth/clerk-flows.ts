// The custom Clerk flows behind one wrapper (phase-11 plan D4, S11–S15, §5.3 "Sign in with a return target"; owner
// WP-C). The form components call these with the resources of `useSignIn()` / `useSignUp()`; every Clerk call of the
// v3 auth pages goes through here, and every error comes back mapped by lib/auth/clerk-errors.ts (never rethrown,
// never logged with the identifier). Passwords and codes go browser → Clerk FAPI only.
//
// Clerk Core 3 (@clerk/nextjs 7): `useSignIn()` / `useSignUp()` return the step-method resources (SignInFuture /
// SignUpFuture). A step resolves to `{ error }` instead of throwing, the resource itself carries the new status, and
// `finalize()` activates the session the flow created (Core 2: `setActive({ session: createdSessionId })`). `step()`
// turns a step's `{ error }` back into one thrown value, so every flow keeps its single catch → mapClerkError path.
//
// The Google / Apple start is the one call that stays on the classic resource: Core 3's `sso()` reuses a sign-in or
// sign-up already on this client (on a sign-in left by a password attempt or a reset code it starts no redirect at all;
// on a sign-up in progress it PATCHes that sign-up). Core 2's `authenticateWithRedirect()` always started a new
// attempt, so the start keeps that method of the client's sign-in / sign-up (`useClerk().client`, public and not
// deprecated in Core 3), and /sso-callback keeps `clerk.handleRedirectCallback()` (components/auth/SsoCallback.tsx).
//
// After every finalize the service worker is told "no current user" (`postSwUser(null)`, lib/pwa/sw-user.ts): the
// per-user page cache must not serve the previous account; the (app) layout posts the real ref on its next boot.
import type { useClerk, useSignIn, useSignUp } from "@clerk/nextjs";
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

/** `useSignIn().signIn`: Clerk Core 3's sign-in resource (SignInFutureResource). */
export type SignInResource = ReturnType<typeof useSignIn>["signIn"];
/** `useSignUp().signUp`: Clerk Core 3's sign-up resource (SignUpFutureResource). */
export type SignUpResource = ReturnType<typeof useSignUp>["signUp"];
/** `useClerk()`: its `client` holds the classic sign-in / sign-up the Google / Apple start uses (see the header). */
export type OAuthClerk = Pick<ReturnType<typeof useClerk>, "client">;

export type FlowError = { kind: "error"; error: MappedClerkError };

/** A Core 3 step's `{ error }` as a thrown value (the flows' one catch path). */
async function step(pending: Promise<{ error: unknown }>): Promise<void> {
  const { error } = await pending;
  if (error) throw error;
}

/** Activates the session a completed sign-in created, then tells the service worker there is no current user. */
export async function finalizeSignIn(signIn: SignInResource): Promise<void> {
  await step(signIn.finalize());
  postSwUser(null);
}

/** Activates the session a completed sign-up created, then tells the service worker there is no current user. */
async function finalizeSignUp(signUp: SignUpResource): Promise<void> {
  await step(signUp.finalize());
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
  input: { identifier: string; password: string },
): Promise<SignInOutcome> {
  // A cookie choice made while signed out goes to the account once this flow signs in (SignInCompletion, FIX-1).
  markConsentSyncPending();
  try {
    // A new sign-in attempt with the identifier and the password (Core 2: `signIn.create({ identifier, password })`).
    await step(signIn.password({ identifier: input.identifier, password: input.password }));
    if (signIn.status === "complete" && signIn.createdSessionId) {
      await finalizeSignIn(signIn);
      return { kind: "complete" };
    }
    if (signIn.status === "needs_second_factor" || signIn.status === "needs_client_trust") {
      // Clerk's Client Trust (a new device) asks for an email code; the prebuilt step only shows the code field, so
      // the code is sent here first (the prebuilt "Resend" works as usual).
      const emailCode = signIn.supportedSecondFactors.some(
        (f) => f.strategy === "email_code" && "emailAddressId" in f && !!f.emailAddressId,
      );
      if (emailCode) await step(signIn.mfa.sendEmailCode());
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
  clerk: OAuthClerk,
  input: { strategy: OAuthStrategy; returnPath: string | null; complete: string },
): Promise<FlowError | null> {
  const signIn = clerk.client?.signIn;
  if (!signIn) return clerkUnavailable("sign-in");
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

export type SignUpMetadata = {
  signupSource: string | null;
  planIntent: "monthly" | "yearly" | null;
  v: 1;
  /** fix-r28: first-touch acquisition (lib/auth/signup-source.ts FirstTouch), only with analytics consent. */
  ft?: { utm_source?: string; utm_medium?: string; utm_campaign?: string; referrer_domain?: string };
};

export async function signUpWithPassword(
  signUp: SignUpResource,
  input: { emailAddress: string; password: string; unsafeMetadata: SignUpMetadata },
): Promise<{ kind: "verify" } | FlowError> {
  // A cookie choice made while signed out goes to the account once this flow signs in (SignInCompletion, FIX-1).
  markConsentSyncPending();
  try {
    // `create`, not `password()`: a new sign-up every time, as Core 2's `signUp.create` (password() PATCHes a sign-up
    // already in progress on this client).
    await step(signUp.create({ emailAddress: input.emailAddress, password: input.password, unsafeMetadata: input.unsafeMetadata }));
    await step(signUp.verifications.sendEmailCode());
    return { kind: "verify" };
  } catch (err) {
    return fail(err, "sign-up");
  }
}

/** Google / Apple from the sign-up page (OAuth emails are verified: S13 is skipped, onboarding next). */
export async function signUpWithOAuth(
  clerk: OAuthClerk,
  input: { strategy: OAuthStrategy; returnPath: string | null; complete: string; unsafeMetadata: SignUpMetadata },
): Promise<FlowError | null> {
  const signUp = clerk.client?.signUp;
  if (!signUp) return clerkUnavailable("sign-up");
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
  code: string,
): Promise<{ kind: "complete" } | { kind: "pending" } | FlowError> {
  try {
    await step(signUp.verifications.verifyEmailCode({ code }));
    if (signUp.status === "complete" && signUp.createdSessionId) {
      await finalizeSignUp(signUp);
      return { kind: "complete" };
    }
    return { kind: "pending" };
  } catch (err) {
    return fail(err, "verify");
  }
}

export async function resendEmailCode(signUp: SignUpResource): Promise<FlowError | null> {
  try {
    await step(signUp.verifications.sendEmailCode());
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
    await step(signUp.update(input.password ? { emailAddress: input.emailAddress, password: input.password } : { emailAddress: input.emailAddress }));
    await step(signUp.verifications.sendEmailCode());
    return { kind: "verify" };
  } catch (err) {
    return fail(err, "sign-up");
  }
}

// ── Reset password (S14) ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A new sign-in for the identifier, then the reset code (Core 2 did both in one `signIn.create({ strategy:
 * "reset_password_email_code", identifier })`). An account without a password has no reset factor: Core 3's sendCode
 * fails with `factor_not_found`, mapped like Core 2's `strategy_for_user_invalid` (clerk-errors.ts).
 */
export async function sendResetCode(signIn: SignInResource, identifier: string): Promise<FlowError | null> {
  try {
    await step(signIn.create({ identifier }));
    await step(signIn.resetPasswordEmailCode.sendCode());
    return null;
  } catch (err) {
    return fail(err, "reset");
  }
}

/**
 * Code, then the new password with `signOutOfOtherSessions` (plan §11 "Session after reset"): the code is checked
 * first (status `needs_new_password`), so a reset always signs the other devices out. Returns the new session id,
 * activated later by "Continue" (`finalizeSignIn`).
 */
export async function resetWithCode(
  signIn: SignInResource,
  input: { code: string; password: string },
): Promise<{ kind: "done"; sessionId: string | null } | FlowError> {
  try {
    // A code already accepted (the password was refused as weak) is not attempted twice.
    if (signIn.status !== "needs_new_password") await step(signIn.resetPasswordEmailCode.verifyCode({ code: input.code }));
    if (signIn.status === "needs_new_password") {
      await step(signIn.resetPasswordEmailCode.submitPassword({ password: input.password, signOutOfOtherSessions: true }));
    }
    if (signIn.status === "complete") return { kind: "done", sessionId: signIn.createdSessionId ?? null };
    return fail({ errors: [{ code: `reset_${signIn.status ?? "incomplete"}` }] }, "reset");
  } catch (err) {
    return fail(err, "reset");
  }
}
