// Phase 11 auth identities for e2e (phase-11 plan §12.3 auth specs; build plan WP-C; interface check §3 item 6).
//
// Phase 11 leases no persona and creates NO Clerk user: the Clerk development instance is shared with the other builds
// and the staging site (no throwaway sign-ups that complete, no password resets on shared users, never
// provision-test-users, never pool users 17–24). What the auth specs use instead:
//   - the shared letter users (`E2E_USER_<L>_EMAIL` / `_PASSWORD`, `+clerk_test` addresses) for real password
//     sign-ins and for "this email is taken";
//   - addresses that never become users: an unknown address (Clerk answers `form_identifier_not_found`) and a sign-up
//     attempt address that stops at the email-code step (Clerk creates a user only when a code is accepted; a
//     `+clerk_test` address gets no email and takes the test code 424242);
//   - FAPI route intercepts for the states Clerk cannot be made to answer on demand (429).
// Steps that would create a user or change a shared user's password are STAGE_B_ONLY: written, and skipped unless
// E2E_AUTH_STAGE_B=1 (stage B runs them against a disposable Clerk instance / users the owner approves).
import type { TestType } from "@playwright/test";
import { CLERK_SIGNUP_SKIP_REASON, clerkSignupAllowed } from "../fixtures/clerk-signup";
import { E2E_EMAIL_DOMAIN, letterEmail } from "../fixtures/users";

/** No P11 persona: nothing is leased or reset (scripts/dev/personas.ts needs no P11 entry). */
export const P11_PERSONAS = {} as const;

/** The shared member signed in by the real password form (plan §12.3 "valid sign-in for user A"). */
export const AUTH_SIGN_IN_LETTER = "A";

/** The email-code Clerk accepts for `+clerk_test` addresses on a development instance. */
export const CLERK_TEST_CODE = "424242";

export function letterCredentials(letter: string, env: NodeJS.ProcessEnv = process.env): { email: string; password: string } {
  const l = letter.toUpperCase();
  const password = env[`E2E_USER_${l}_PASSWORD`];
  if (!password) throw new Error(`E2E_USER_${l}_PASSWORD is not set (apps/web/.env.test)`);
  return { email: letterEmail(l, env), password };
}

const tag = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24) || "x";

/** An address no user has (Clerk: form_identifier_not_found). Never signed up. */
export function unknownEmail(label: string): string {
  return `e2e-nobody-${tag(label)}+clerk_test@${E2E_EMAIL_DOMAIN}`;
}

/** A sign-up attempt address: used up to the email-code step only, so no user is ever created. */
export function signUpAttemptEmail(label: string): string {
  return `e2e-signup-attempt-${tag(label)}-${Date.now().toString(36)}+clerk_test@${E2E_EMAIL_DOMAIN}`;
}

/** Steps that need a new Clerk user or a password change on a real one (interface check §3 item 6). */
export const STAGE_B_ONLY = {
  verifySuccess: "accepting the email code creates a Clerk user (stage B: disposable users only)",
  signUpMetadata: "reading unsafeMetadata back needs the user the verified sign-up creates (stage B)",
  accountCreatedOnce: "the server sink's account_created needs a real new account (stage B; the Postgres contract test proves once-only)",
  resetSuccess: "a correct reset code changes the account's password (never on a shared user; stage B)",
  resetOtherSession: "signing other devices out needs a completed reset (stage B)",
} as const;

/** The STAGE_B_ONLY steps that create a Clerk user (a verified sign-up): they also need E2E_ALLOW_SIGNUP=1. */
const CREATES_CLERK_USER: ReadonlySet<keyof typeof STAGE_B_ONLY> = new Set(["verifySuccess", "signUpMetadata", "accountCreatedOnce"]);

/** Skips a STAGE_B_ONLY step unless E2E_AUTH_STAGE_B=1 (and E2E_ALLOW_SIGNUP=1 for a step that creates a user). */
export function stageBOnly(test: TestType<object, object>, key: keyof typeof STAGE_B_ONLY): void {
  test.skip(process.env.E2E_AUTH_STAGE_B !== "1", `stage B only: ${STAGE_B_ONLY[key]}`);
  if (CREATES_CLERK_USER.has(key)) test.skip(!clerkSignupAllowed(), CLERK_SIGNUP_SKIP_REASON);
}

type AuthPath = "/sign-in" | "/sign-up" | "/sign-up/verify" | "/reset-password";
const GALLERY: Record<AuthPath, string> = { "/sign-in": "sign-in", "/sign-up": "sign-up", "/sign-up/verify": "verify", "/reset-password": "reset" };

/** A URL pattern for an auth screen, the real path or (E2E_AUTH_LIVE_GALLERY=1) its live gallery page. */
export function authUrlPattern(path: AuthPath, rest = ""): RegExp {
  const real = path.replace(/\//g, "\\/");
  return new RegExp(`(${real}|\\/dev\\/ui\\/p11\\/${GALLERY[path]})(\\?|$)${rest}`);
}

/**
 * The URL of a custom auth screen. On a server whose `auth-v3` switch is off (a `next dev` started without
 * OPS_OVERRIDE), E2E_AUTH_LIVE_GALLERY=1 drives the same forms through the dev gallery's live mode
 * (`/dev/ui/p11/<screen>?live=1`).
 */
export function authUrl(path: AuthPath, query: Record<string, string> = {}): string {
  const live = process.env.E2E_AUTH_LIVE_GALLERY === "1";
  const screen = GALLERY[path];
  const q = new URLSearchParams(live ? { live: "1", ...query } : query).toString();
  const base = live ? `/dev/ui/p11/${screen}` : path;
  return q ? `${base}?${q}` : base;
}

/** The seeded Kasparov–Topalov legend position (content seed; P8 slug rules in the catalogue adapter). */
// The stored slug (B11 writes `kasparov-topalov-1999`; a stored slug wins over the derived one, plan 8.1), the same row
// positions-catalogue.spec.ts reads. It was the derived slug, which resolves to no position (FIX-1, regression round 1).
export const KT_RETURN_PATH = "/play/legend/kasparov-topalov-1999";
