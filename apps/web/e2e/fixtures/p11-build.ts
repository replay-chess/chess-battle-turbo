// Which Phase 11 switches the build under test has (FIX-1): every project runs an on-build (the Playwright config's
// default) except `flags-off` (E2E_FLAGS_OFF=1) and a run that sets a switch to "off" for its servers. Specs written
// before Phase 11 use these to assert today's page on an off-build and the v3 page on an on-build, instead of failing
// on whichever they did not expect.
const off = (name: string) => process.env.E2E_FLAGS_OFF === "1" || process.env[name] === "off";

/** NEXT_PUBLIC_PUBLIC_V3: the v3 marketing site, the provider split (no Clerk / TanStack on static pages), v3 error pages. */
export const V3_SITE = !off("NEXT_PUBLIC_PUBLIC_V3");
/** NEXT_PUBLIC_CONSENT_BAR: the consent bar and consent-gated telemetry. */
export const CONSENT_BAR_SITE = !off("NEXT_PUBLIC_CONSENT_BAR");
/** NEXT_PUBLIC_PWA_V3: the v3 service worker (first load not claimed), /offline, the install and update prompts. */
export const PWA_V3_SITE = !off("NEXT_PUBLIC_PWA_V3");
/**
 * Where a signed-out trial CTA creates the account (lib/auth/sign-up-path.ts): `/sign-up` on a v3-site build, Clerk's
 * `/sign-in` without it (`/sign-up` is a 404 there). Escaped for a RegExp.
 */
export const SIGN_UP_PATH_RE = V3_SITE ? "\\/sign-up" : "\\/sign-in";
/** The same path, unescaped (`/sign-up` or `/sign-in`), for exact href checks. */
export const SIGN_UP_PATH = V3_SITE ? "/sign-up" : "/sign-in";
