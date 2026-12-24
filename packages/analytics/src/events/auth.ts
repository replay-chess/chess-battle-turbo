// Auth events (phase-11 plan §10.1, §10.2, S11-S15; TST X6). Client events are consent-gated (D6); never the email,
// the identifier or a Clerk message: a Clerk error code only. `account_created` is a server event (posthog-node in
// `after()` from provisionUser(), only when the row was really inserted) sent before anyone could be
// asked, as a count without the account's ref (../service-events.ts).
import { z } from "zod";

export const AUTH_METHODS = ["password", "google", "apple"] as const;
export const OAUTH_PROVIDERS = ["google", "apple"] as const;
/** `?source` of /sign-up folded to its kind (plan S12: `position:<slug>` → position, `blog:<slug>` → blog). */
export const SIGNUP_SOURCE_KINDS = [
  "nav",
  "landing_hero",
  "landing_price_monthly",
  "landing_price_yearly",
  "pricing",
  "position",
  "challenge",
  "blog",
  "other",
  "none",
  // The native apps (docs/native, 02-auth-account-billing.md §13 item 3).
  "ios",
  "android",
] as const;
/** `?plan` of /sign-up, or `none`. */
export const SIGNUP_PLANS = ["monthly", "yearly", "none"] as const;
export const VERIFY_FAILURES = ["incorrect", "expired", "too_many"] as const;
/** The return target's kind (CT http/return-target ReturnTargetKind) or `none`. */
export const AUTH_TARGET_KINDS = ["legend_position", "legend", "opening", "challenge", "page", "none"] as const;

/** A Clerk error code (`form_password_incorrect`, `form_identifier_not_found`, `too_many_requests`, …). */
const clerkCode = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const method = z.enum(AUTH_METHODS);
const source = z.enum(SIGNUP_SOURCE_KINDS);
const plan = z.enum(SIGNUP_PLANS);

export const authClientEvents = {
  auth_signin_viewed: z.object({ has_return_target: z.boolean(), target_kind: z.enum(AUTH_TARGET_KINDS) }).strict(),
  auth_signin_submitted: z.object({ method }).strict(),
  auth_signin_failed: z.object({ code: clerkCode }).strict(),
  auth_signin_completed: z.object({ method }).strict(),
  auth_reset_clicked: z.object({}).strict(),
  auth_signup_viewed: z.object({ source, plan }).strict(),
  auth_signup_started: z.object({ method }).strict(),
  auth_signup_failed: z.object({ code: clerkCode }).strict(),
  auth_signup_completed: z.object({ method, source, plan }).strict(),
  auth_verify_viewed: z.object({}).strict(),
  auth_verify_failed: z.object({ code: z.enum(VERIFY_FAILURES) }).strict(),
  auth_verify_resent: z.object({}).strict(),
  auth_verify_completed: z.object({}).strict(),
  auth_reset_started: z.object({}).strict(),
  auth_reset_code_sent: z.object({}).strict(),
  auth_reset_failed: z.object({ code: clerkCode }).strict(),
  auth_reset_completed: z.object({}).strict(),
  /** S15 `/sso-callback`. */
  auth_oauth_returned: z.object({ provider: z.enum(OAUTH_PROVIDERS), outcome: z.enum(["ok", "cancelled", "error"]) }).strict(),
} as const;

/** Server events (posthog-node, `distinct_id = referenceId`, no device properties). */
export const authServerEvents = {
  /** provisionUser() inserted the users row (once per account: the webhook and the first /api/me cannot both send it). */
  account_created: z.object({ method, signup_source: source }).strict(),
} as const;

export const authEvents = { ...authClientEvents, ...authServerEvents } as const;
