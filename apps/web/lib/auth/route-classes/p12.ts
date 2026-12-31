// Phase 12 route classes (phase-12 plan §4.0, §11.1, §11.2, D12-9; interface check §1.2, D-A, D-B). Pure: no Next,
// Clerk or clock access; the environment comes in as a parameter. The classifier is ./index.ts; middleware.ts does not
// change (P12 has no edge rule: the redirects are next.config rules or page-level, D-A).
//
// Everything here follows `tournaments-v3` as the edge can see it, exactly as P10's `account-v3` (p10.ts
// accountV3AtEdge): the flag is a PostHog flag evaluated per viewer on the server, which the edge cannot do, so
// - with FLAGS_OVERRIDE honoured (NEXT_PUBLIC_APP_ENV dev|test and ALLOW_TEST_HOOKS=1) and naming the flag, its value
//   decides: `tournaments-v3:off` (the flags-off e2e project) gives today's classes exactly;
// - otherwise (every deployed site) the P12 classes apply and the pages decide per viewer. `/t/*` and the new APIs
//   do not exist today, so classing them changes nothing for a flag-off viewer (they 404 in the page or route). The
//   three legacy URLs (`/tournaments`, `/tournament/*`, `/join-tournament/*`) become public at the edge: with the flag
//   off for the viewer their page must keep today's member gate itself (`requireMemberPage()` on the flag-off branch,
//   P12-E2's page switches, interface check D-A), because middleware no longer redirects a signed-out or non-member
//   visitor there. Flag on: they are public (D12-9: lists and invites are open; joining needs membership in the API).
//
// Classes (route-map.md §5 "P12", plan §11.2):
// - public (Clerk runs; the pages read the session for the viewer's state): `/tournaments` (+ `/tournaments/:slug`,
//   which next.config redirects to `/t/:slug` before middleware runs), `/t/*`, `/tournament/*`, `/join-tournament/*`.
// - api_no_clerk: the public tournament reads that share their path with no session route (TOU-1, TOU-2, TOU-6,
//   TOU-11, TOU-12): `auth: "public"` and the same bytes for every viewer, so Clerk never runs for them.
//   `/api/tournaments/{slug}/participants` (GET public, POST member), `…/me`, `…/results/me`, start, end and leave
//   keep `api`: route classes match paths, not methods (as P9's challenge reads).
// - `/admin(.*)` stays P1's signed_in class (D-B: no `(admin)` group); the layout, pages and APIs check the DB role.
import type { RouteClassSet } from "./index";

type Env = Readonly<Record<string, string | undefined>>;

export const TOURNAMENTS_V3_FLAG = "tournaments-v3";

/** The P12 lists while `tournaments-v3` may be on at the edge (exported for tests; production uses the lists below). */
export const P12_ROUTE_CLASSES: RouteClassSet = {
  publicPages: ["/tournaments(.*)", "/t/(.*)", "/tournament(.*)", "/join-tournament(.*)"],
  staticPages: [],
  memberPages: [],
  signedInPages: [],
  noClerkApi: [
    "/api/tournaments",
    "/api/tournaments/:slug",
    "/api/tournaments/:slug/standings",
    "/api/tournaments/:slug/results",
    "/api/tournament-invites/:code",
  ],
};

const EMPTY: RouteClassSet = { publicPages: [], staticPages: [], memberPages: [], signedInPages: [], noClerkApi: [] };

/** The P12 lists for one edge value of `tournaments-v3`: off adds nothing, so the classifier answers as before P12. */
export function p12RouteClasses(tournamentsV3: boolean): RouteClassSet {
  return tournamentsV3 ? P12_ROUTE_CLASSES : EMPTY;
}

/** lib/env-server.ts testHooksEnabled(), restated so this data module imports nothing at runtime (as p08.ts, p10.ts). */
function overrideHonoured(env: Env): boolean {
  const appEnv = env.NEXT_PUBLIC_APP_ENV;
  return (appEnv === "dev" || appEnv === "test") && env.ALLOW_TEST_HOOKS === "1";
}

/**
 * `tournaments-v3` as the edge sees it (see the header): the FLAGS_OVERRIDE value when the override is honoured and
 * names the flag (the last entry wins, as lib/flags parseFlagsOverride), else true, meaning "the pages decide".
 */
export function tournamentsV3AtEdge(env: Env): boolean {
  if (!overrideHonoured(env)) return true;
  let value: boolean | null = null;
  for (const part of (env.FLAGS_OVERRIDE ?? "").split(",")) {
    const sep = part.lastIndexOf(":");
    if (sep <= 0 || part.slice(0, sep).trim() !== TOURNAMENTS_V3_FLAG) continue;
    const v = part.slice(sep + 1).trim().toLowerCase();
    if (v === "on" || v === "true" || v === "1") value = true;
    else if (v === "off" || v === "false" || v === "0") value = false;
  }
  return value ?? true;
}

const lists = p12RouteClasses(tournamentsV3AtEdge(process.env));

export const publicPages: readonly string[] = lists.publicPages;

export const staticPages: readonly string[] = lists.staticPages ?? [];

export const memberPages: readonly string[] = lists.memberPages;

export const signedInPages: readonly string[] = lists.signedInPages;

export const noClerkApi: readonly string[] = lists.noClerkApi;
