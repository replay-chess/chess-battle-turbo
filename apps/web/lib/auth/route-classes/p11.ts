// Phase 11 route classes (phase-11 plan §7.4 steps 1 and 7, D5; interface check R0.5, R0.6). Pure data; the classifier
// is ./index.ts.
//
// Static (`public_static`: middleware runs, but Clerk never does): the marketing documents that read no session on the
// server, plus the static system pages. The plan puts them outside the middleware matcher; the matcher literal is not
// narrowed in P11 (it cannot depend on a deploy switch, R0.5), so the class is how they skip Clerk's work and its
// handshake redirect (P3's `/r/<code>` precedent, FIX-1). None of them calls auth()/currentUser() server-side (grep,
// 2026-11-19); their signed-in chrome comes from clerk-js in the browser (legacy pages) or the cookie hint (v3, D3).
// - `/` is NOT static (R0.6): P5's landing rule (signed-in member → /home) is decided in middleware from the claims.
// - `/pricing` stays `public`: the v3 page reads its signed-in state from clerk-js on the client only, but it keeps
//   Clerk's middleware so `/api/checkout` round trips after a handshake behave as today (WP0 spike, hand-back).
// - `/docs(.*)` stays public (the page goes away for a redirect in WP-B).
//
// Public (Clerk runs, nothing is required): the auth pages (signed-in visitors are redirected by the auth-page rule,
// lib/auth/access-rules.ts) and the system page /too-many-requests. `/p/(.*)` is P10's (cross-phase note).
//
// No-Clerk APIs: the public, cookie-free, CDN-cached routes. `/api/contact`, `/api/consent`, `/api/feedback` read an
// optional viewer, so they keep the default `api` class.

export const publicPages: readonly string[] = [
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/reset-password",
  "/sso-callback",
  "/too-many-requests",
  // fix-r16 item 3: the sign-out page (a signed-out visitor goes home; never sent to sign-in first).
  "/sign-out",
];

export const staticPages: readonly string[] = [
  "/about",
  "/help",
  "/contact",
  "/terms",
  "/privacy",
  "/cookies",
  "/licenses",
  "/blog(.*)",
  "/press",
  "/careers",
  "/community",
  "/how-we-grade",
  "/offline",
  "/maintenance",
];

export const memberPages: readonly string[] = [];

export const signedInPages: readonly string[] = [];

export const noClerkApi: readonly string[] = ["/api/search", "/api/return-target", "/api/system/notice", "/api/help", "/api/content/legal(.*)"];

/**
 * The API routes that take anonymous writes (plan §11 "CSRF": "covers contact, consent, feedback"). The middleware
 * refuses a cross-site browser request to them with or without a session cookie (rules.ts `anonymousWrites`, FIX-1):
 * a `text/plain` POST needs no preflight, so without this any page could file feedback from its visitors' browsers.
 */
export const anonymousWriteApi: readonly string[] = ["/api/contact", "/api/consent", "/api/feedback"];

export function isAnonymousWriteApi(pathname: string): boolean {
  return anonymousWriteApi.includes(pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname);
}
