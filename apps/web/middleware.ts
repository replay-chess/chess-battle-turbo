// Middleware (plan phase-01 §7.6, P1-11). The code is frozen after Phase 1: routes change class through data files in
// lib/auth/route-classes/ (one per phase), never here.
//
// Order, cheapest first:
//   1. scanner probe → 404, nothing else (no Clerk; only X-Robots-Tag off production);
//   2. x-request-id / x-mw-start / x-rc-pathname on the forwarded request; X-Robots-Tag on non-production responses;
//   7. (EDGE_DOC_LIMIT=on) per-isolate document limiter on /legends and /openings → rewrite to /too-many-requests, 429;
//   3. api_no_clerk (webhooks, cron, health, /api/openings) and public_static pages (P3 `/r/<code>`: ISR snapshots that
//      read no session) → straight through, Clerk never runs;
//   4. cookie-authenticated cross-site API mutation → 403 envelope;
//   5. Clerk: (P11) the maintenance document gate and the auth-page rule; public pages pass; any other page needs a
//      session (→ sign-in); API calls always pass (handlers 401/402);
//      (P10, account-v3) before that: `/@{username}` rewrite and the paused member's redirect (route-classes/p10.ts);
//   6. (MIDDLEWARE_MEMBER_GATE=on) member pages: claim md.entitled === false → /pricing?reason=required|ended.
// (P13, NEXT_PUBLIC_LAUNCH_EDGE=on only) right after step 1: legacy API tombstones → 410 `gone`; on the pre-launch host
//   every request that is not an open path goes through the Clerk handler, whose first step is the gate (404 unless
//   admin or allow-listed; then the tombstones and step 4's cross-site refusal for an allowed viewer; the gate comes
//   before any tombstone there, lib/launch/edge-steps.ts); finish() adds noindex on non-canonical hosts in production.
import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { MW_START_HEADER, REQUEST_ID_HEADER, requestIdFrom } from "@/lib/api/request-id";
import { classify, type RouteClass } from "@/lib/auth/route-classes";
import { isAnonymousWriteApi } from "@/lib/auth/route-classes/p11";
import { accountV3AtEdge, p10EdgeRule } from "@/lib/auth/route-classes/p10";
import {
  CROSS_SITE_MESSAGE,
  PATHNAME_HEADER,
  ROBOTS_HEADER,
  ROBOTS_VALUE,
  clientIpOf,
  createDocLimiter,
  crossSiteBlocked,
  docLimitEnabled,
  hasClerkSessionCookie,
  isDocLimitedPath,
  isDocumentRequest,
  memberGateEnabled,
  memberGateTarget,
  noindexFor,
  returnPathOf,
  tooManyRequestsPath,
} from "@/lib/auth/route-classes/rules";
import { authPageRule } from "@/lib/auth/access-rules";
import { isLandingPath, landingTarget } from "@/lib/home/landing";
import { cookieSecureFor } from "@/lib/onboarding/claim-cookie";
import { isDocumentNavigation, onboardingGate } from "@/lib/onboarding/guard";
import { maintenanceGate } from "@/lib/system/maintenance-gate";
import { requestHostOf, requestHostsOf, nonCanonicalNoindex } from "@/lib/launch/canonical-host";
import { activeTombstones, isLegacyTombstone, legacyGoneResponse } from "@/lib/launch/legacy-tombstones";
import { prelaunchDenied, prelaunchStep, prelaunchViewerAllowed, allowListOf } from "@/lib/launch/prelaunch-gate";
import { LAUNCH_EDGE } from "@/lib/launch/switch";
import { launchEdgeEntry } from "@/lib/launch/edge-steps";

type Prepared = { cls: RouteClass; requestId: string; forward: Headers; startedAt: number };

/** What the outer function computed, handed to the Clerk handler (Clerk passes the same request object through). */
const prepared = new WeakMap<Request, Prepared>();

const docLimiter = createDocLimiter();

/** P10: `account-v3` as the edge can know it (lib/auth/route-classes/p10.ts accountV3AtEdge; the same value p10.ts classes with). */
const P10_EDGE = accountV3AtEdge(process.env);

function prepare(req: NextRequest): Prepared {
  const cls = classify(req.nextUrl.pathname);
  const requestId = requestIdFrom(req.headers);
  const forward = new Headers(req.headers);
  forward.set(REQUEST_ID_HEADER, requestId);
  forward.set(MW_START_HEADER, String(Date.now()));
  if (cls !== "api" && cls !== "api_no_clerk") {
    forward.set(PATHNAME_HEADER, returnPathOf(req.nextUrl.pathname, req.nextUrl.search));
  }
  return { cls, requestId, forward, startedAt: Date.now() };
}

const pass = (p: Prepared) => NextResponse.next({ request: { headers: p.forward } });

// P13: this deployment's tombstones (lib/launch/legacy-tombstones.ts): the base list, plus in production the kept legacy
// prefixes its launch variant's rollout retires. Literal reads, so Next inlines them (RC_LAUNCH_VARIANT comes from
// next.config.js `env`).
const TOMBSTONES = activeTombstones({
  NEXT_PUBLIC_APP_ENV: process.env.NEXT_PUBLIC_APP_ENV,
  NEXT_PUBLIC_LAUNCH_EDGE: process.env.NEXT_PUBLIC_LAUNCH_EDGE,
  RC_LAUNCH_VARIANT: process.env.RC_LAUNCH_VARIANT,
  LEARN_PUBLIC_V3: process.env.LEARN_PUBLIC_V3,
});

const withClerk = clerkMiddleware(async (auth, req) => {
  const p = prepared.get(req) ?? prepare(req);

  // ── P13 pre-launch gate (phase-13 plan §7.1 R3; lib/launch/prelaunch-gate.ts). On the pre-launch host only (the P13
  // block below routes every non-open request here, even the classes that skip Clerk elsewhere): admins and
  // PRELAUNCH_ALLOWLIST user ids pass, everyone else gets a 404. An allowed request then continues as on any host.
  if (LAUNCH_EDGE && prelaunchStep(requestHostsOf(req.headers), req.nextUrl.pathname, process.env) === "check") {
    const { userId, sessionClaims } = await auth();
    if (!prelaunchViewerAllowed(userId, sessionClaims, allowListOf(process.env))) return prelaunchDenied(req, p.requestId);
    // QA (lib/launch/edge-steps.ts): an allowed viewer still meets the tombstones and P1's cross-site refusal (step 4),
    // which the lane enters this handler ahead of.
    if (isLegacyTombstone(req.nextUrl.pathname, TOMBSTONES, req.headers)) return legacyGoneResponse(p.requestId);
    const refused = crossSiteRefusal(req, p);
    if (refused) return refused;
    if (p.cls === "api_no_clerk" || p.cls === "public_static") return pass(p);
  }
  // ── end P13 pre-launch gate ──

  // ── P5 landing rule (phase-05 plan §4.8; owner WP-H). The only P5 block in this file: a signed-in member who opens
  // `/` lands on /home. Claims only (the session cookie, read locally): no database, no flags (/home enforces `home`
  // itself, off → /play). Rules and tests: lib/home/landing.ts.
  if (isLandingPath(req.nextUrl.pathname)) {
    const { sessionClaims } = await auth();
    const target = landingTarget(sessionClaims?.md, process.env);
    if (target) return NextResponse.redirect(new URL(target, req.url), 302);
  }
  // ── end P5 landing rule ──

  // ── P11 maintenance gate and auth-page rule (phase-11 plan §7.4 steps 3 and 5; interface check R0.5). The only P11
  // block in this file: the bodies are lib/system/maintenance-gate.ts (WP-F: `(app)`, onboarding and checkout documents
  // during an active notice → the 503 maintenance page) and lib/auth/access-rules.ts (WP-C: a signed-in visitor on
  // /sign-in or /sign-up → their destination). Both return null otherwise. Static pages never get here.
  if (p.cls !== "api") {
    const gated = await maintenanceGate(req, (await auth()).sessionClaims);
    if (gated) return gated;
    const authPage = await authPageRule(req, auth);
    if (authPage) return authPage;
  }
  // ── end P11 block ──

  // ── P10 profile rewrite and paused gate (phase-10 plan D1, §11.4; interface check §0.9). The only P10 block in this
  // file: the rules are lib/auth/route-classes/p10.ts p10EdgeRule (unit-tested). `/@{username}` → `/u/…` signed in,
  // `/p/…` signed out; a paused member on a member page → /settings/membership. With `account-v3` off at the edge
  // (accountV3AtEdge) it is skipped and nothing changes.
  if (P10_EDGE && p.cls !== "api") {
    const { userId, sessionClaims } = await auth();
    const action = p10EdgeRule({
      pathname: req.nextUrl.pathname,
      cls: p.cls,
      signedIn: Boolean(userId),
      md: sessionClaims?.md,
      memberGate: memberGateEnabled(process.env),
      accountV3: P10_EDGE,
    });
    if (action && "rewrite" in action) {
      const url = req.nextUrl.clone();
      url.pathname = action.rewrite;
      return NextResponse.rewrite(url, { request: { headers: p.forward } });
    }
    if (action && "redirect" in action) return NextResponse.redirect(new URL(action.redirect, req.url), 302);
  }
  // ── end P10 block ──

  // API routes: middleware never redirects; handlers answer 401/402/403.
  if (p.cls === "api" || p.cls === "public") return pass(p);

  const { userId, sessionClaims, redirectToSignIn } = await auth();
  if (!userId) return redirectToSignIn({ returnBackUrl: req.url });

  // ── P4 onboarding rule (phase-04 plan §8.1, D4-16, D4-29; owner WP-F). The only P4 block in this file: the rules
  // live in lib/onboarding/guard.ts (unit-tested). Not onboarded (claims) and no rc_onb → /onboarding?redirect_url=…
  // with rc_onb_next; a lapsed member on /onboarding → /pricing?reason=ended; a valid rc_act skips the member gate.
  const onb = await onboardingGate({
    md: sessionClaims?.md,
    clerkUserId: userId,
    pathname: req.nextUrl.pathname,
    search: req.nextUrl.search,
    cookie: (name) => req.cookies.get(name)?.value,
    nowMs: Date.now(),
    env: process.env,
    secure: cookieSecureFor(req.url, process.env),
    navigation: isDocumentNavigation(req.headers),
  });
  if (onb.redirect || onb.setCookies.length || onb.skipMemberGate) {
    const res = onb.redirect ? NextResponse.redirect(new URL(onb.redirect, req.url), 302) : pass(p);
    for (const cookie of onb.setCookies) res.headers.append("Set-Cookie", cookie);
    return res;
  }
  // ── end P4 onboarding rule ──

  if (p.cls === "member" && memberGateEnabled(process.env)) {
    const target = memberGateTarget(sessionClaims?.md, `${req.nextUrl.pathname}${req.nextUrl.search}`);
    if (target) return NextResponse.redirect(new URL(target, req.url), 302);
  }
  return pass(p);
});

/** Step 4's answer for a cookie-authenticated API mutation from another site (403 envelope), else null. */
function crossSiteRefusal(req: NextRequest, p: Prepared): Response | null {
  if (
    p.cls !== "api" ||
    !crossSiteBlocked({
      method: req.method,
      hasSessionCookie: hasClerkSessionCookie(req.cookies.getAll().map((c) => c.name)),
      secFetchSite: req.headers.get("sec-fetch-site"),
      origin: req.headers.get("origin"),
      requestOrigin: req.nextUrl.origin,
      siteUrl: process.env.NEXT_PUBLIC_SITE_URL,
      anonymousWrites: isAnonymousWriteApi(req.nextUrl.pathname),
    })
  ) {
    return null;
  }
  const body = { error: { code: "forbidden", message: CROSS_SITE_MESSAGE, requestId: p.requestId } };
  return NextResponse.json(body, {
    status: 403,
    headers: { [REQUEST_ID_HEADER]: p.requestId, "Cache-Control": "private, no-store" },
  });
}

/** Response headers every non-scanner response carries. */
function finish(res: Response, p: Prepared): Response {
  // API handlers set x-request-id themselves (the same id, forwarded above); only pages get it from here.
  if (p.cls !== "api" && p.cls !== "api_no_clerk" && !res.headers.has(REQUEST_ID_HEADER)) {
    res.headers.set(REQUEST_ID_HEADER, p.requestId);
  }
  if (noindexFor(process.env)) res.headers.set(ROBOTS_HEADER, ROBOTS_VALUE);
  // P13 (phase-13 plan §7.1 R5): in production, hosts other than www/apex (next., *.vercel.app) say noindex too.
  if (LAUNCH_EDGE && nonCanonicalNoindex(requestHostOf(p.forward), process.env)) res.headers.set(ROBOTS_HEADER, ROBOTS_VALUE);
  // fix-r2 (staging 2026-12-04 F2/M3): the middleware's own time (Clerk's session check, the maintenance gate's Edge
  // Config read) as a Server-Timing entry outside production, next to route()'s auth/app/db/total entries on API
  // responses, so a slow page or call can be told apart: edge (mw), function start (route()'s mwlag) or the handler.
  // fix-r3 (lost requests): `mwt` = the epoch ms the middleware saw the request, so the client can tell a request that
  // reached the platform late (lost or queued on the way: `slow_request.reach_ms`) from one the server was slow on.
  if (process.env.NEXT_PUBLIC_APP_ENV !== "production") res.headers.append("Server-Timing", `mw;dur=${Date.now() - p.startedAt}, mwt;desc="${p.startedAt}"`);
  return res;
}

export default async function middleware(req: NextRequest, ev: NextFetchEvent): Promise<Response> {
  const p = prepare(req);

  // Step 1: probes never reach Clerk or a function. Non-production still says noindex (P1-17).
  if (p.cls === "scanner") {
    return new NextResponse(null, {
      status: 404,
      headers: noindexFor(process.env) ? { [ROBOTS_HEADER]: ROBOTS_VALUE } : undefined,
    });
  }

  // ── P13 launch edge rules (phase-13 plan §5.5, §7.1 R3–R4; interface check N3; bodies in lib/launch/*). Inert unless
  // the build set NEXT_PUBLIC_LAUNCH_EDGE=on. Tombstones: the old bundle's API calls answer 410 `gone` before Clerk and
  // before any handler. Pre-launch host: every request that is not an open path goes through the Clerk handler, where
  // the gate runs first (above, in withClerk).
  // QA: the gate before the tombstones on the lane (plan §7.1 order, lib/launch/edge-steps.ts).
  if (LAUNCH_EDGE) {
    const entry = launchEdgeEntry(requestHostsOf(req.headers), req.nextUrl.pathname, process.env, TOMBSTONES, req.headers);
    if (entry === "tombstone") return finish(legacyGoneResponse(p.requestId), p);
    if (entry === "gate") {
      prepared.set(req, p);
      return finish((await withClerk(req, ev)) ?? pass(p), p);
    }
  }
  // ── end P13 launch edge rules ──

  // Step 7: optional best-effort document limiter on the public catalogue.
  if (
    docLimitEnabled(process.env) &&
    p.cls === "public" &&
    isDocLimitedPath(req.nextUrl.pathname) &&
    isDocumentRequest(req.method, req.headers)
  ) {
    const r = docLimiter.hit(clientIpOf(req.headers), Date.now());
    if (r.limited) {
      const target = tooManyRequestsPath(r.retryAfterSec, `${req.nextUrl.pathname}${req.nextUrl.search}`);
      return finish(
        NextResponse.rewrite(new URL(target, req.url), {
          status: 429,
          headers: { "Retry-After": String(r.retryAfterSec), "Cache-Control": "private, no-store" },
        }),
        p,
      );
    }
  }

  // Step 3: self-verifying and public CDN-cached APIs, and the session-free public pages, skip Clerk entirely.
  if (p.cls === "api_no_clerk" || p.cls === "public_static") return finish(pass(p), p);

  // Step 4: a cookie-authenticated mutation must come from this site.
  const refused = crossSiteRefusal(req, p);
  if (refused) return finish(refused, p);

  // Steps 5 and 6.
  prepared.set(req, p);
  const res = (await withClerk(req, ev)) ?? pass(p);
  return finish(res, p);
}

export const config = {
  matcher: [
    // Pages: skip Next internals, the Sentry tunnel (/monitoring), the PostHog proxy (/ingest), OG images, workers,
    // PWA service-worker files and every static file family in public/ (images, sounds and video, fonts, engine
    // files, data files, manifests, crawler text files, source maps). A static file must never meet auth: a stale
    // session would redirect it to the Clerk sign-in page, cross-origin (CORS error, no sound). route-classes.test.ts walks
    // public/ against this list. The extension must end the path, so a dotted slug (/profile/a.jsmith) still meets
    // auth. Scanner paths (.php, .env, …) stay inside so step 1 answers them.
    // P13 (verify-1 re-run security finding 3): an extension skips the middleware only for a root-level file or under
    // the asset folders of public/ (and the opening TSVs). A dotted last segment under a page (/review/x.js, /u/a.json)
    // meets the middleware like any page: before, it skipped Clerk, the auth() of the page threw and it answered 500 on
    // every host (and rendered ungated on the pre-launch lane).
    '/((?!_next|ingest|monitoring|og(?:/|$)|workers|sw\\.js|workbox-|api/health|api/webhook|api/cron|api/openings$|openings/[^/?]*\\.tsv$|(?:[^/?]*|(?:board_icons|chess-icons|fonts|icons|images|screenshots|sounds|engine|data)/[^?]*)\\.(?:html?|css|js|json|map|jpe?g|webp|avif|png|gif|svg|ico|ttf|otf|woff2?|webm|mp4|mp3|m4a|ogg|wav|wasm|txt|tsv|csv|docx?|xlsx?|zip|webmanifest)$).*)',
    // API routes always run (static-looking API paths too), except the self-verifying / CDN-cached ones above.
    '/(api(?!/health|/webhook|/cron|/openings$)|trpc)(.*)',
  ],
}
