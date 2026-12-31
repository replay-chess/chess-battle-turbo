// The `next.playchess.tech` pre-launch lane gate (phase-13 plan §4 S3, §5.4, §7.1 R3, §11.3; owner P13-G).
//
// The lane runs the launch build on real production data, so only the owner's accounts and the smoke account may see it:
// a session whose Clerk user id is in PRELAUNCH_ALLOWLIST (comma list) or whose claims carry the ADMIN role
// (`isAdminClaims`, the maintenance gate's rule). Both are in the session token, so the gate needs no lookup. Everyone
// else, signed in or not, gets a plain 404: documents are rewritten to the not-found page (status 404), API calls get the
// `not_found` envelope, so the lane reveals nothing. Sign-in, the SSO callback, Next's assets and static files, the health
// check, the rehearsal webhooks and the HMAC-signed internal routes stay open so the owner can sign in and the lane works.
//
// Where it runs (only on a LAUNCH_EDGE build: middleware.ts, "P13 launch edge rules"):
//   - on a preview deployment of the production project (VERCEL_ENV=preview with APP_ENV production) it runs for EVERY
//     host. That deployment is the lane (`next.` and the `launch` branch's own `*.vercel.app` URLs, verify-1 security
//     F3), so it fails closed: no spelling of a host (a trailing-dot FQDN, a client-sent X-Forwarded-Host naming www, a
//     new alias) can reach it ungated (verify-1 re-run security finding 1);
//   - elsewhere (the production deployment, dev, local builds) it runs when ANY host the request names is the
//     pre-launch host (PRELAUNCH_HOST, default next.playchess.tech): `Host` and every `X-Forwarded-Host` entry, each
//     lower-cased without its port and its trailing dot. A forged header can therefore add the gate, never remove it. Static files and Next assets never reach the middleware (its matcher leaves them out),
// so no extension is open here: a dotted path that does reach it (a sitemap, `/sign-up/x.js` …) is a page or a route
// and meets the gate (verify-1 security F2). The lane paths the matcher leaves out but that render app content are
// rewritten to the same 404 in config/rewrites/p13.mjs.
import { NextResponse, type NextRequest } from "next/server";
import { isAdminClaims, type GateClaims } from "@/lib/system/maintenance-gate";

type Env = Readonly<Record<string, string | undefined>>;

export const PRELAUNCH_HOST_DEFAULT = "next.playchess.tech";
/** Never a route: folders starting with "_" are private in the App Router, so this always renders the root 404. */
export const PRELAUNCH_NOT_FOUND_PATH = "/_rc/not-found";
export const PRELAUNCH_NOT_FOUND_MESSAGE = "Not found.";

/** Lower-case host without the port and the FQDN's trailing dot ("Next.Playchess.Tech.:443" → "next.playchess.tech"). */
export function bareHost(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.+$/, "");
}

/** Every host a request names: `Host`, then each `X-Forwarded-Host` entry, normalised (`bareHost`), empties dropped. */
export function requestHostsOf(headers: Pick<Headers, "get">): string[] {
  const forwarded = (headers.get("x-forwarded-host") ?? "").split(",");
  return [headers.get("host"), ...forwarded].map(bareHost).filter(Boolean);
}

/** A preview deployment of the production project: the lane's own deployment, gated for every host. */
export function isProductionPreview(env: Env): boolean {
  return env.VERCEL_ENV === "preview" && (env.NEXT_PUBLIC_APP_ENV ?? env.APP_ENV) === "production";
}

export function prelaunchHostOf(env: Env): string {
  return bareHost(env.PRELAUNCH_HOST) || PRELAUNCH_HOST_DEFAULT;
}

type Hosts = string | null | undefined | readonly (string | null | undefined)[];

/**
 * Whether a request naming these hosts is on the lane: always on a production preview deployment (fail closed), else
 * when any of them is the pre-launch host.
 */
export function isPrelaunchHost(hosts: Hosts, env: Env): boolean {
  if (isProductionPreview(env)) return true;
  const lane = prelaunchHostOf(env);
  const list = typeof hosts === "string" || hosts == null ? [hosts] : hosts;
  return list.some((h) => bareHost(h) === lane);
}

/** Paths that pass without a session check (plan §7.1 R3). No file extension: static files never reach the gate. */
const OPEN = /^\/(?:sign-in(?:\/[^.]*)?|sso-callback(?:\/.*)?|_next\/.*|api\/health(?:\/.*)?|api\/webhook\/.*|api\/internal\/.*)$/;

export function isPrelaunchOpenPath(pathname: string): boolean {
  return OPEN.test(pathname);
}

/** PRELAUNCH_ALLOWLIST as a set of Clerk user ids. */
export function allowListOf(env: Env): ReadonlySet<string> {
  return new Set((env.PRELAUNCH_ALLOWLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean));
}

/** Whether this viewer may see the lane: an admin, or a signed-in user on the allow-list. */
export function prelaunchViewerAllowed(userId: string | null | undefined, claims: GateClaims, allow: ReadonlySet<string>): boolean {
  if (isAdminClaims(claims)) return true;
  return Boolean(userId && allow.has(userId));
}

/**
 * Where the gate stands for a request: `skip` (not the pre-launch host: the gate never runs), `open` (an open path on
 * the lane), or `check` (the session decides: run the Clerk handler and ask `prelaunchViewerAllowed`).
 */
export function prelaunchStep(hosts: Hosts, pathname: string, env: Env): "skip" | "open" | "check" {
  if (!isPrelaunchHost(hosts, env)) return "skip";
  return isPrelaunchOpenPath(pathname) ? "open" : "check";
}

/** The denied answer: a 404 JSON `not_found` for API calls, the not-found page (404) for everything else. */
export function prelaunchDenied(req: NextRequest, requestId: string): Response {
  const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };
  if (req.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: { code: "not_found", message: PRELAUNCH_NOT_FOUND_MESSAGE, requestId } },
      { status: 404, headers: { ...headers, "x-request-id": requestId } },
    );
  }
  return NextResponse.rewrite(new URL(PRELAUNCH_NOT_FOUND_PATH, req.url), { status: 404, headers });
}
