// Sign-up attribution (phase-11 plan S12 "Attribution", §7.7). `/sign-up?source=…&plan=…` becomes Clerk
// `unsafeMetadata: { signupSource, planIntent, v: 1 }`; the Clerk webhook and provisionUser() copy an allowlisted
// `signupSource` (≤ 200 chars) into `User.signupSource` once, and `account_created` carries its kind. Pure and
// client-safe (no zod: the kinds repeat `@repo/analytics` SIGNUP_SOURCE_KINDS, checked by the drift test).

/** Fixed sources (plan S12). `position:<slug>` and `blog:<slug>` are the two parameterised ones. */
export const SIGNUP_SOURCES = [
  "nav",
  "landing_hero",
  "landing_price_monthly",
  "landing_price_yearly",
  "pricing",
  "challenge",
  "other",
  // The native apps' (NATIVE_SIGNUP_SOURCES): set in Clerk's `unsafeMetadata.signupSource`, never by the web's `?source`.
  "ios",
  "android",
] as const;

/** An account made in the iOS or Android app (docs/native, 02-auth-account-billing.md §13 item 3). */
export const NATIVE_SIGNUP_SOURCES = ["ios", "android"] as const;
export type NativeSignupSource = (typeof NATIVE_SIGNUP_SOURCES)[number];

/** `account_created.signup_source` / `auth_signup_*.source` (the @repo/analytics enum). */
export const SIGNUP_SOURCE_KIND_VALUES = [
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
  "ios",
  "android",
] as const;
export type SignupSourceKind = (typeof SIGNUP_SOURCE_KIND_VALUES)[number];

export const SIGNUP_SOURCE_MAX = 200;
const SLUG = /^[a-z0-9][a-z0-9-]{0,150}$/;

/** The allowlisted source, or null (unknown values are dropped, never stored). */
export function normaliseSignupSource(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (!v || v.length > SIGNUP_SOURCE_MAX) return null;
  if ((SIGNUP_SOURCES as readonly string[]).includes(v)) return v;
  const m = /^(position|blog):(.+)$/.exec(v);
  return m && SLUG.test(m[2]!) ? v : null;
}

/** The kind of an allowlisted source (`position:<slug>` → `position`); `none` for null. */
export function signupSourceKind(source: string | null | undefined): SignupSourceKind {
  const v = normaliseSignupSource(source);
  if (!v) return "none";
  const head = v.split(":", 1)[0]!;
  return (SIGNUP_SOURCE_KIND_VALUES as readonly string[]).includes(head) ? (head as SignupSourceKind) : "other";
}

export type PlanIntent = "monthly" | "yearly";

/** `?plan` → monthly | yearly, else null. */
export function normalisePlanIntent(raw: unknown): PlanIntent | null {
  return raw === "monthly" || raw === "yearly" ? raw : null;
}

/** Clerk `unsafeMetadata` for a web sign-up (plan S12). The apps' own sources are not a web page's to claim. */
export function signupMetadata(source: unknown, plan: unknown): { signupSource: string | null; planIntent: PlanIntent | null; v: 1 } {
  const known = normaliseSignupSource(source);
  const web = (NATIVE_SIGNUP_SOURCES as readonly (string | null)[]).includes(known) ? null : known;
  return { signupSource: web, planIntent: normalisePlanIntent(plan), v: 1 };
}

/** The `signupSource` of a Clerk user's `unsafeMetadata` (webhook `unsafe_metadata`, Backend API `unsafeMetadata`). */
export function signupSourceFromMetadata(unsafeMetadata: unknown): string | null {
  if (!unsafeMetadata || typeof unsafeMetadata !== "object" || Array.isArray(unsafeMetadata)) return null;
  return normaliseSignupSource((unsafeMetadata as { signupSource?: unknown }).signupSource);
}
