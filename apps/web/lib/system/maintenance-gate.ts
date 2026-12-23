// The maintenance document gate (phase-11 plan §7.4 step 3, D10, S20; owner WP-F). Middleware (the P11 block in
// middleware.ts) calls it for every page request that reaches the Clerk handler, with the session claims.
//
// - Document requests only (GET/HEAD, not an RSC fetch or a router prefetch, `sec-fetch-dest` absent or `document`, or
//   `sec-fetch-mode: navigate` for a navigation the service worker forwards with `sec-fetch-dest: empty`) to
//   the `(app)` routes, onboarding, checkout, analysis and admin (GATED_PAGE_PREFIXES; a test walks app/(app) so a new
//   top-level route is never missed). Marketing, legal, auth, /offline, /maintenance and every other public page are
//   never gated.
// - While the notice is `active` with `affects` including `"all"` (an area-only notice leaves pages up: its APIs answer
//   503 instead) and the claims are not an admin's (`md.role === "ADMIN"`): a rewrite to the static /maintenance page,
//   URL unchanged, status 503, `Retry-After`, `Cache-Control: no-store`, `x-rc-maintenance: 1`, `X-Robots-Tag: noindex`.
// - Anything else → `null`. Only this branch reads Edge Config in middleware (getOps(), adaptive memo D10); a request
//   that is not a gated document never reads it.
//
// The service worker treats a response with `x-rc-maintenance` as a failure and never stores it (worker/maintenance.ts).
import { NextResponse, type NextRequest } from "next/server";
import type { SystemNoticeV1 } from "@repo/contracts/http/system";
import { normalizePath } from "@/lib/auth/route-classes";
import { isDocumentRequest } from "@/lib/auth/route-classes/rules";
import { retryAfterSecFor } from "./notice";
import { getActiveNotice } from "./notice.server";

/** The session claims as Clerk's middleware `auth()` returns them (`md` = the app's public metadata claim). */
export type GateClaims = { md?: unknown } | null | undefined;

/** The page every gated document is rewritten to. */
export const MAINTENANCE_PATH = "/maintenance";
/** Marks a maintenance answer (the SW and the e2e check it). */
export const MAINTENANCE_HEADER = "x-rc-maintenance";

/** Every top-level `(app)` route, plus onboarding, checkout, analysis and admin. */
export const GATED_PAGE_PREFIXES: readonly string[] = [
  "/challenge",
  "/coach",
  "/game",
  "/games",
  "/home",
  "/join",
  "/join-tournament",
  // Only the member lessons: /learn, /learn/legends and /learn/openings are Phase 8's public pages.
  "/learn/lessons",
  "/legacy",
  "/legends",
  // fix-r14b: /membership decides per viewer (settings or pricing), an (app) route.
  "/membership",
  "/openings",
  "/play",
  "/position",
  "/practice",
  "/profile",
  "/queue",
  "/review",
  "/s",
  "/settings",
  // Phase 12: the v3 tournament pages (/t/<slug>, its join and results).
  "/t",
  "/tournament",
  "/tournaments",
  "/train",
  "/u",
  "/onboarding",
  "/checkout",
  "/analysis",
  "/admin",
];

/** True for a gated page path (segment boundary: `/play` covers `/play/x`, never `/playlist`). */
export function isGatedPagePath(pathname: string): boolean {
  const p = normalizePath(pathname);
  return GATED_PAGE_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
}

/** True when the claims say admin (`md.role === "ADMIN"`, lib/auth/claims.ts). */
export function isAdminClaims(claims: GateClaims): boolean {
  const md = claims?.md;
  return Boolean(md && typeof md === "object" && (md as { role?: unknown }).role === "ADMIN");
}

export type GateInput = {
  method: string;
  pathname: string;
  headers: Pick<Headers, "get">;
  claims: GateClaims;
};

/**
 * A document load for the gate: P1's isDocumentRequest(), plus a navigation a service worker forwards. Chromium sends
 * the worker's `fetch(event.request)` for a navigation with `Sec-Fetch-Dest: empty` but keeps `Sec-Fetch-Mode:
 * navigate` (an RSC fetch or a prefetch is `cors`/`no-cors`). Without this every member whose tab the v3 worker
 * controls would get the app instead of the maintenance page (INTEGRATE-FULL owner test, row 6).
 */
export function isGateDocument(method: string, headers: Pick<Headers, "get">): boolean {
  if (isDocumentRequest(method, headers)) return true;
  const m = method.toUpperCase();
  return (m === "GET" || m === "HEAD") && headers.get("sec-fetch-mode") === "navigate" && !headers.get("rsc") && !headers.get("next-router-prefetch");
}

/** The pure decision: the Retry-After seconds of a rewrite, or null to pass. */
export function maintenanceGateDecision(input: GateInput, notice: SystemNoticeV1 | null, nowMs: number): { retryAfterSec: number } | null {
  if (!notice || notice.mode !== "active" || !notice.affects.includes("all")) return null;
  if (!isGateDocument(input.method, input.headers)) return null;
  if (!isGatedPagePath(input.pathname)) return null;
  if (isAdminClaims(input.claims)) return null;
  return { retryAfterSec: retryAfterSecFor(notice, nowMs) };
}

/** The rewrite for a gated request (headers of plan §7.4 step 3). */
export function maintenanceRewrite(req: NextRequest, retryAfterSec: number): NextResponse {
  return NextResponse.rewrite(new URL(MAINTENANCE_PATH, req.url), {
    status: 503,
    headers: {
      "Retry-After": String(retryAfterSec),
      "Cache-Control": "no-store",
      [MAINTENANCE_HEADER]: "1",
      "X-Robots-Tag": "noindex",
    },
  });
}

export type MaintenanceGateDeps = { activeNotice: () => Promise<SystemNoticeV1 | null>; now: () => number };

const defaultDeps: MaintenanceGateDeps = { activeNotice: () => getActiveNotice(), now: () => Date.now() };

/**
 * A rewrite to the maintenance page for a gated document request, else `null`.
 * @param req the middleware request
 * @param claims the session claims (`null`/`undefined` when signed out)
 * @param deps the notice source and clock (tests)
 */
export async function maintenanceGate(req: NextRequest, claims: GateClaims, deps: MaintenanceGateDeps = defaultDeps): Promise<NextResponse | null> {
  const input: GateInput = { method: req.method, pathname: req.nextUrl.pathname, headers: req.headers, claims };
  // Cheap checks first: most requests never read the notice.
  if (!isGatedPagePath(input.pathname) || !isGateDocument(input.method, input.headers)) return null;
  const decision = maintenanceGateDecision(input, await deps.activeNotice(), deps.now());
  return decision ? maintenanceRewrite(req, decision.retryAfterSec) : null;
}
