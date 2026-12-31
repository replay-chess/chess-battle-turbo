// Auth events (phase-11 plan §10.1, §10.2, S11-S15; TST X6). Client events are consent-gated (D6); never the email,
// the identifier or a Clerk message: a Clerk error code only. `account_created` is a server event (posthog-node in
// `after()` from provisionUser(), only when the row was really inserted) sent without browser consent as part of
// operating the service (plan §10.2, Q10): WP-G marks it consentExempt in the registry.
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
  /** fix-r28: the sign-up button of a shared review page (`/r/<code>`). */
  "share",
  "other",
  "none",
] as const;
/** Which form rendered a sign-in / sign-up page: Clerk's prebuilt component or the custom flow (fix-r28). */
export const AUTH_FORMS = ["prebuilt", "custom"] as const;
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
const form = z.enum(AUTH_FORMS).optional();
/**
 * First-touch acquisition values (fix-r28): a `utm_*` parameter folded to lower case in a closed charset (≤ 64), and
 * the referring host only (never a path or a query). Both come from the visitor's first page, held in the `rc_ft`
 * cookie that exists only with analytics consent.
 */
export const UTM_VALUE = /^[a-z0-9][a-z0-9_.+-]{0,63}$/;
export const REFERRER_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const utm = z.string().regex(UTM_VALUE);
const referrerDomain = z.string().max(80).regex(REFERRER_DOMAIN);

export const authClientEvents = {
  auth_signin_viewed: z.object({ has_return_target: z.boolean(), target_kind: z.enum(AUTH_TARGET_KINDS), form }).strict(),
  auth_signin_submitted: z.object({ method }).strict(),
  auth_signin_failed: z.object({ code: clerkCode }).strict(),
  auth_signin_completed: z.object({ method }).strict(),
  auth_reset_clicked: z.object({}).strict(),
  auth_signup_viewed: z.object({ source, plan, form }).strict(),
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
  account_created: z
    .object({
      method,
      signup_source: source,
      /** fix-r28: first-touch acquisition, only when the visitor allowed analytics before signing up. */
      utm_source: utm.optional(),
      utm_medium: utm.optional(),
      utm_campaign: utm.optional(),
      referrer_domain: referrerDomain.optional(),
    })
    .strict(),
  /** fix-r28: a new Clerk user was linked to an existing users row by its verified primary email (no new account). */
  account_relinked: z.object({ method, signup_source: source }).strict(),
  /**
   * fix-r28: the Clerk `session.created` webhook (a sign-in or the session of a new sign-up). The payload carries no
   * sign-in strategy, so `method` is sent only when it is known.
   */
  auth_session_started: z.object({ method: method.optional() }).strict(),
} as const;

export const authEvents = { ...authClientEvents, ...authServerEvents } as const;
