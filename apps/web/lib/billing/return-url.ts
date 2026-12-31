/**
 * Pure helpers for the URL a checkout returns to. No environment or framework
 * access, so the checkout route stays thin and these rules can be unit tested.
 *
 * Phase 11 (plan §8.2, WP-C): the safety checks are the shared core of
 * lib/navigation/return-to.ts (`parseAppPath`), so checkout and auth return URLs
 * refuse the same tricks; the checkout allow-list below stays this module's.
 */
import { parseAppPath, underPrefix } from "@/lib/navigation/return-to";

/**
 * Paths a checkout may return to. Anything else falls back to /pricing so the
 * return URL can never be turned into an open redirect.
 */
export const RETURN_PATH_PREFIXES: readonly string[] = [
  "/pricing",
  "/onboarding",
  "/play",
  "/queue",
  "/challenge",
  "/join",
  "/join-tournament",
  "/tournament",
  "/game",
  "/legends",
  "/openings",
  "/position",
  "/profile",
  // Phase 3 (phase-03 plan §3.2): the review, archive and practice pages send a lapsed or never-member viewer to
  // /pricing with redirect_url = the page. `/analysis` goes at H4, when the legacy pages are deleted.
  "/review",
  "/games",
  "/practice",
  "/analysis",
  // Phase 4 (phase-04 plan §3 return-url row): the activation page itself and the v3 destinations.
  "/checkout",
  "/settings",
  "/home",
  "/train",
  "/learn",
  // Phase 9 (phase-09 plan §11.2): a shared position `/s/<code>` (the challenge link `/join/<code>` is covered above).
  "/s/",
  // Phase 12 (phase-12 plan §4.2, §5.3): the tournament invite `/t/<slug>/join?…&autojoin=1` and the list send a lapsed
  // or never-member viewer to /pricing; checkout returns there and the invite joins (INTEGRATE-FULL, regression:
  // renew-invite-return).
  "/t",
  "/tournaments",
];

export const DEFAULT_RETURN_PATH = "/pricing";

/**
 * Origin the user should land on after paying: the origin of BILLING_RETURN_ORIGIN when it is an http(s) URL (only
 * its origin is used: a path, query or credentials in the value are dropped), otherwise `fallback` (the canonical
 * site). A `javascript:` / `data:` value or anything unparsable never becomes an origin.
 */
export function resolveAppOrigin(
  env: { BILLING_RETURN_ORIGIN?: string },
  fallback: string,
): string {
  const configured = env.BILLING_RETURN_ORIGIN?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if ((url.protocol === "https:" || url.protocol === "http:") && url.hostname) return url.origin;
    } catch {
      // fall through to the canonical site
    }
  }
  return fallback;
}

/** True when `returnPath` is an app-relative path on the allowlist. */
export function isAllowedReturnPath(returnPath: string | undefined): returnPath is string {
  const url = parseAppPath(returnPath);
  return !!url && underPrefix(url.pathname, RETURN_PATH_PREFIXES);
}

/**
 * Builds an absolute same-site return URL (the pre-Phase-4 pricing return). Unsafe or missing
 * paths fall back to /pricing; the caller's query string is preserved and
 * `checkout=success` is appended so the landing page knows to confirm
 * activation.
 */
export function buildReturnUrl(returnPath: string | undefined, origin: string): string {
  const safePath = isAllowedReturnPath(returnPath) ? returnPath : DEFAULT_RETURN_PATH;
  const url = new URL(safePath, origin);
  url.searchParams.set("checkout", "success");
  return url.toString();
}

// ── Phase 4: the activation return (phase-04 plan 7.5.1 step 6, 8.5; D4-29) ──────────────────────────────────────

export type ActivationSource = "pricing" | "onboarding" | "paywall" | "renew";
/** What a checkout sells (plans.ts ProductKey; spelled out so this module stays import-free). */
export type CheckoutProductKey = "monthly" | "yearly" | "lifetime";

/** Where every non-onboarding checkout (and onboarding while `onboarding-v3` is off) returns to. */
export const CHECKOUT_ACTIVATING_PATH = "/checkout/activating";
/** The onboarding step that confirms the trial (onboarding-v3 on). */
export const ONBOARDING_ACTIVATING_PATH = "/onboarding/activating";
/** The onboarding plan step (onboarding-v3 on): an onboarding checkout's back link. */
export const ONBOARDING_PLAN_PATH = "/onboarding/plan";

/**
 * A same-site path a checkout may continue to, or null: app-relative, on the allow-list at a segment boundary
 * (`/play` and `/play/x`, never `/playground`), no backslash, no control character, no protocol-relative or encoded
 * tricks (the path is resolved against a sentinel origin and must stay on it). Returns path + query (+ hash).
 */
export function safeActivationPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const p = raw.trim();
  // The shared core (plan §8.2) plus this module's extra refusal of encoded slashes in the path.
  const url = parseAppPath(p);
  if (!url || /%2f|%5c/i.test(p.split("?")[0] ?? "")) return null;
  return underPrefix(url.pathname, RETURN_PATH_PREFIXES) ? `${url.pathname}${url.search}${url.hash}` : null;
}

/**
 * The destination carried by a return path that is itself an activation URL (`checkoutReturnPath()` builds
 * `/checkout/activating?redirect_url=…`), so a checkout never nests one activation page inside another.
 */
function unwrapActivation(path: string): string | null {
  const url = new URL(path, "https://replay.invalid");
  if (url.pathname !== CHECKOUT_ACTIVATING_PATH) return path;
  return safeActivationPath(url.searchParams.get("redirect_url"));
}

/**
 * Builds the absolute URL the billing provider returns to after a payment (plan 7.5.1 step 6). The adapter appends
 * only its own `checkout_id` (the activation read checks it belongs to the viewer); the server adds only what it can
 * vouch for (`checkout`, `source`, `plan`, a checked `redirect_url`).
 *
 * - `onboarding` with onboarding-v3 on → `/onboarding/activating?checkout=success&plan=…`.
 * - every other source, and onboarding while the flag is off (the legacy page has no activation step of its own) →
 *   `/checkout/activating?checkout=success&source=…&plan=…&redirect_url=<safe path>`; the legacy onboarding page is
 *   its default destination. An unsafe or missing path is dropped (the page then continues to /games).
 */
export function buildActivationReturnUrl(
  source: ActivationSource,
  returnPath: string | null | undefined,
  origin: string,
  options: { onboardingV3: boolean; plan: CheckoutProductKey },
): string {
  if (source === "onboarding" && options.onboardingV3) {
    const url = new URL(ONBOARDING_ACTIVATING_PATH, origin);
    url.searchParams.set("checkout", "success");
    url.searchParams.set("plan", options.plan);
    return url.toString();
  }
  const safe = safeActivationPath(returnPath);
  const destination = (safe ? unwrapActivation(safe) : null) ?? (source === "onboarding" ? "/onboarding" : null);
  const url = new URL(CHECKOUT_ACTIVATING_PATH, origin);
  url.searchParams.set("checkout", "success");
  url.searchParams.set("source", source);
  url.searchParams.set("plan", options.plan);
  if (destination) url.searchParams.set("redirect_url", destination);
  return url.toString();
}

/**
 * The provider checkout page's back link (its "return to the merchant" link: the buyer did not pay). Never a provider
 * parameter, always an allow-listed page on our origin: the onboarding plan step for an onboarding checkout (the
 * legacy `/onboarding` page while onboarding-v3 is off), else /pricing. A subscription plan rides along as `?plan=`
 * so the picker opens on what the buyer chose.
 */
export function buildCheckoutBackUrl(
  source: ActivationSource,
  origin: string,
  options: { onboardingV3: boolean; plan: CheckoutProductKey },
): string {
  const path = source === "onboarding" ? (options.onboardingV3 ? ONBOARDING_PLAN_PATH : "/onboarding") : DEFAULT_RETURN_PATH;
  const url = new URL(path, origin);
  // The pricing page has no lifetime picker value; the onboarding plan step shows Lifetime when opened with plan=lifetime.
  if (options.plan !== "lifetime" || source === "onboarding") url.searchParams.set("plan", options.plan);
  return url.toString();
}

/**
 * Where /checkout/activating continues after success (plan 4.9): the checked `redirect_url`, never /checkout/* (no
 * loop); /onboarding while setup is not done; else /home (P5 plan §4.8: members land on Home).
 */
export function activationDestination(redirectUrl: string | null | undefined, onboarded: boolean): string {
  if (!onboarded) return "/onboarding";
  const safe = safeActivationPath(redirectUrl);
  return safe && !safe.startsWith("/checkout") ? safe : "/home";
}
