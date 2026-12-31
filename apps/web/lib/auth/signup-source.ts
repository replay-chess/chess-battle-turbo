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
  // fix-r28: the sign-up button of a shared review page (`/r/<code>` → `/pricing?source=share` → `/sign-up`).
  "share",
  "other",
] as const;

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
  "share",
  "other",
  "none",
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

// ── First-touch acquisition (fix-r28) ───────────────────────────────────────────────────────────────────────────────
// The visitor's first page is remembered in the `rc_ft` cookie, which exists only with analytics consent
// (lib/consent/apply.ts). At sign-up its campaign values and the referring host ride in Clerk `unsafeMetadata.ft`, and
// `account_created` carries them. `unsafeMetadata` is writable by the browser, so every value is checked again on the
// server against the same closed formats (never free text, never a path or a query).

/** `account_created.utm_*` (the @repo/analytics UTM_VALUE): lower case, closed charset, ≤ 64. */
const UTM_VALUE = /^[a-z0-9][a-z0-9_.+-]{0,63}$/;
/** `account_created.referrer_domain` (the @repo/analytics REFERRER_DOMAIN): a host only. */
const REFERRER_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export type FirstTouch = { utm_source?: string; utm_medium?: string; utm_campaign?: string; referrer_domain?: string };

function utmOf(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim().toLowerCase();
  return UTM_VALUE.test(v) ? v : undefined;
}

/** A referring host (lower case, `www.` kept), or undefined: an unparsable value, an IP, a bare name or one over 80. */
export function referrerDomainOf(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim().toLowerCase();
  return v.length <= 80 && REFERRER_DOMAIN.test(v) && !/^[0-9.]+$/.test(v) ? v : undefined;
}

/** The allowlisted first-touch values of any record (`rc_ft` fields or `unsafeMetadata.ft`); unknown keys are dropped. */
export function normaliseFirstTouch(raw: unknown): FirstTouch {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const out: FirstTouch = {};
  const source = utmOf(r.utm_source);
  const medium = utmOf(r.utm_medium);
  const campaign = utmOf(r.utm_campaign);
  const referrer = referrerDomainOf(r.referrer_domain);
  if (source) out.utm_source = source;
  if (medium) out.utm_medium = medium;
  if (campaign) out.utm_campaign = campaign;
  if (referrer) out.referrer_domain = referrer;
  return out;
}

/** The `rc_ft` cookie's value (`utm_source=…&utm_campaign=…&ref=<host>&path=…`, already URL-decoded) as first-touch values. */
export function firstTouchFromCookieValue(value: string | null | undefined): FirstTouch {
  if (!value) return {};
  try {
    const p = new URLSearchParams(value);
    return normaliseFirstTouch({
      utm_source: p.get("utm_source"),
      utm_medium: p.get("utm_medium"),
      utm_campaign: p.get("utm_campaign"),
      referrer_domain: p.get("ref"),
    });
  } catch {
    return {};
  }
}

/** The first-touch values of a Clerk user's `unsafeMetadata` (`ft`), checked again. */
export function firstTouchFromMetadata(unsafeMetadata: unknown): FirstTouch {
  if (!unsafeMetadata || typeof unsafeMetadata !== "object" || Array.isArray(unsafeMetadata)) return {};
  return normaliseFirstTouch((unsafeMetadata as { ft?: unknown }).ft);
}

export type SignupMetadata = { signupSource: string | null; planIntent: PlanIntent | null; v: 1; ft?: FirstTouch };

/** Clerk `unsafeMetadata` for a sign-up (plan S12); `ft` only when the visitor has first-touch values (fix-r28). */
export function signupMetadata(source: unknown, plan: unknown, firstTouch?: FirstTouch | null): SignupMetadata {
  const ft = normaliseFirstTouch(firstTouch);
  return {
    signupSource: normaliseSignupSource(source),
    planIntent: normalisePlanIntent(plan),
    v: 1,
    ...(Object.keys(ft).length > 0 ? { ft } : {}),
  };
}

/** The `signupSource` of a Clerk user's `unsafeMetadata` (webhook `unsafe_metadata`, Backend API `unsafeMetadata`). */
export function signupSourceFromMetadata(unsafeMetadata: unknown): string | null {
  if (!unsafeMetadata || typeof unsafeMetadata !== "object" || Array.isArray(unsafeMetadata)) return null;
  return normaliseSignupSource((unsafeMetadata as { signupSource?: unknown }).signupSource);
}
