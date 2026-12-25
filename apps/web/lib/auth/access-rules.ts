// The auth-page rule (phase-11 plan §7.4 step 5; owner WP-C). Middleware (the P11 block in middleware.ts) calls it for
// every page that reaches the Clerk handler; it answers only for the exact paths /sign-in and /sign-up.
//
// - signed out, or any other path (`/sign-up/verify`, `/sign-in/factor-*`, `/sign-in/sso-callback`, …) → `null`
//   (middleware carries on as today);
// - signed in on /sign-in or /sign-up → a 307 to `returnPathFromParam(redirect_url, host)` when allowed, else
//   `md.onboarded ? (md.entitled ? "/home" : "/pricing") : "/onboarding"` (an admin, or any onboarded viewer while the
//   paywall is off, counts as entitled, as P5's landing rule does).
// No database, no flag lookup, no fetch: claims only (the session cookie, read locally by Clerk). It is part of the v3
// auth pages: with NEXT_PUBLIC_PUBLIC_V3 off it never answers (today's prebuilt <SignIn> redirects a signed-in visitor
// itself), so the switches-off site is unchanged.
import type { ClerkMiddlewareAuth } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import type { RcPublicMetadata } from "@/lib/auth/claims";
import { hasMemberAccess, paywallOnFrom } from "@/lib/auth/member-access";
import { returnPathFromParam } from "@/lib/navigation/return-to";
import { PUBLIC_V3 } from "@/lib/p11/switches";

/** The paths the rule answers for (exact, after one trailing slash is dropped). */
export const AUTH_PAGE_PATHS: readonly string[] = ["/sign-in", "/sign-up"];

export type AuthPageInput = {
  pathname: string;
  search: string;
  signedIn: boolean;
  md: unknown;
  env?: Readonly<Record<string, string | undefined>>;
  /** The request's host: an absolute `redirect_url` (Clerk's middleware writes one) counts only on this host. */
  host?: string;
};

/** True for /sign-in and /sign-up (one trailing slash allowed), never their sub-steps. */
export function isAuthPagePath(pathname: string): boolean {
  const p = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return AUTH_PAGE_PATHS.includes(p);
}

/** Where a signed-in viewer goes without a usable `redirect_url`. */
export function signedInHome(md: unknown, env: Readonly<Record<string, string | undefined>> = {}): string {
  const c = md && typeof md === "object" && !Array.isArray(md) ? (md as Partial<RcPublicMetadata>) : {};
  if (c.onboarded !== true) return "/onboarding";
  const member = hasMemberAccess({ entitled: c.entitled === true, admin: c.role === "ADMIN", paywall: paywallOnFrom(env.BILLING_PAYWALL) });
  return member ? "/home" : "/pricing";
}

/** The pure rule: the redirect target for this request, or null. */
export function authPageTarget(input: AuthPageInput): string | null {
  if (!input.signedIn || !isAuthPagePath(input.pathname)) return null;
  const redirect = new URLSearchParams(input.search).get("redirect_url");
  return returnPathFromParam(redirect, input.host) ?? signedInHome(input.md, input.env);
}

/**
 * A redirect for a signed-in visitor on an auth page, else `null`.
 * @param req the middleware request
 * @param auth the Clerk middleware `auth` (called only when the path is an auth page)
 */
export async function authPageRule(req: NextRequest, auth: ClerkMiddlewareAuth): Promise<NextResponse | null> {
  if (!PUBLIC_V3 || !isAuthPagePath(req.nextUrl.pathname)) return null;
  const { userId, sessionClaims } = await auth();
  const target = authPageTarget({
    pathname: req.nextUrl.pathname,
    search: req.nextUrl.search,
    signedIn: !!userId,
    md: sessionClaims?.md,
    env: process.env,
    host: req.nextUrl.host,
  });
  return target ? NextResponse.redirect(new URL(target, req.url), 307) : null;
}
