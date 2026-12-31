// Phase 10 route classes and edge rules (phase-10 plan §0.3 D1, §3.2 middleware row, §11.1, §13 WP0 task 0.4;
// interface check §0.8, §0.9). Pure: no Next, Clerk or clock access; the environment comes in as a parameter. The
// classifier is ./index.ts; middleware.ts makes the one P10 call (p10EdgeRule).
//
// Everything here is behind `account-v3`. The flag is a PostHog flag evaluated per viewer on the server, which the
// edge cannot do (lib/flags is server-only, never imported by middleware). So the edge reads only what it can know:
// - FLAGS_OVERRIDE, honoured exactly as the server honours it (testHooksEnabled(): NEXT_PUBLIC_APP_ENV dev|test and
//   ALLOW_TEST_HOOKS=1). `account-v3:off` there (the flags-off e2e project, P10_FLAGS=off) gives today's classes and no
//   rewrite at all; `account-v3:on` the P10 ones.
// - Otherwise (every deployed site) the P10 classes apply and the pages and handlers decide per viewer: `/u/[username]`,
//   `/p/[username]`, the player APIs and the unsubscribe/push-click endpoints answer 404 while the flag is off for that
//   viewer (`anon` for a signed-out one), the same answer a URL that does not exist gets today. No class below changes
//   what an existing page or API does: `/@x`, `/u/x`, `/p/x`, `/email/unsubscribe` and every listed API path have no
//   route today, and `/profile/edit` is P1's public `/profile/[referenceId]` page only for the impossible referenceId
//   "edit" (refs are cuids).
//
// Classes (route-map.md §5, plan §3.2):
// - public (Clerk runs, nothing required): `/@{username}`. Clerk must run here because the rewrite depends on the
//   session: signed in → `/u/{username}` (dynamic, per viewer), signed out → `/p/{username}` (ISR, D1).
// - public_static (Clerk never runs): `/p/{username}` (the guest profile reads no session, D1) and `/email/unsubscribe`
//   (token-authenticated, opened from mail clients: never a Clerk handshake redirect).
// - signed_in: `/u/*`, `/profile` (→ 307 `/@{me}`), `/profile/edit` (narrows P1's public `/profile/(.*)`, newest phase
//   wins), `/settings/*`. Not member: a non-member may open the allow-list below; the member-only sections redirect to
//   `/settings/account` in the page (§11.1), never to /pricing from middleware.
// - api_no_clerk: the public player reads PLY-1…6 (`auth:"public"`, `public-static`, D1: same body for everyone) and the
//   two token-authenticated endpoints ME-17b, ME-18. `/api/players/{u}/me` (PLY-7) needs the session and keeps `api`:
//   the `:username` segment matches exactly one path segment (index.ts compilePattern).
import type { RouteClass, RouteClassSet } from "./index";

type Env = Readonly<Record<string, string | undefined>>;

export const ACCOUNT_V3_FLAG = "account-v3";

/** The P10 lists while `account-v3` may be on at the edge (exported for tests; production uses the lists below). */
export const P10_ROUTE_CLASSES: RouteClassSet = {
  publicPages: ["/@:username"],
  staticPages: ["/p/(.*)", "/email/unsubscribe"],
  memberPages: [],
  signedInPages: ["/u/(.*)", "/profile", "/profile/edit", "/settings(.*)"],
  noClerkApi: [
    "/api/players/search",
    "/api/players/:username",
    "/api/players/:username/rating-history",
    "/api/players/:username/games",
    "/api/players/:username/stats",
    "/api/players/:username/milestones",
    "/api/email/unsubscribe",
    "/api/push/clicked",
  ],
};

const EMPTY: RouteClassSet = { publicPages: [], staticPages: [], memberPages: [], signedInPages: [], noClerkApi: [] };

/** The P10 lists for one edge value of `account-v3`: off adds nothing, so the classifier answers exactly as before P10. */
export function p10RouteClasses(accountV3: boolean): RouteClassSet {
  return accountV3 ? P10_ROUTE_CLASSES : EMPTY;
}

/** lib/env-server.ts testHooksEnabled(), restated so this data module imports nothing at runtime (p08.ts does the same). */
function overrideHonoured(env: Env): boolean {
  const appEnv = env.NEXT_PUBLIC_APP_ENV;
  return (appEnv === "dev" || appEnv === "test") && env.ALLOW_TEST_HOOKS === "1";
}

/**
 * `account-v3` as the edge sees it (see the header): the FLAGS_OVERRIDE value when the override is honoured and names
 * the flag (the last entry wins, as lib/flags parseFlagsOverride), else true, meaning "the pages decide per viewer".
 */
export function accountV3AtEdge(env: Env): boolean {
  if (!overrideHonoured(env)) return true;
  let value: boolean | null = null;
  for (const part of (env.FLAGS_OVERRIDE ?? "").split(",")) {
    const sep = part.lastIndexOf(":");
    if (sep <= 0 || part.slice(0, sep).trim() !== ACCOUNT_V3_FLAG) continue;
    const v = part.slice(sep + 1).trim().toLowerCase();
    if (v === "on" || v === "true" || v === "1") value = true;
    else if (v === "off" || v === "false" || v === "0") value = false;
  }
  return value ?? true;
}

const lists = p10RouteClasses(accountV3AtEdge(process.env));

export const publicPages: readonly string[] = lists.publicPages;

export const staticPages: readonly string[] = lists.staticPages ?? [];

export const memberPages: readonly string[] = lists.memberPages;

export const signedInPages: readonly string[] = lists.signedInPages;

export const noClerkApi: readonly string[] = lists.noClerkApi;

// ---------------------------------------------------------------------------------------------------------------------
// `/@{username}` (D1): one path segment after "@", nothing below it (the profile's tabs are `?tab=`, plan §4.1).

const PROFILE_PATH = /^\/@([^/]+)\/?$/;

/**
 * The internal path middleware rewrites `/@{username}` to: `/u/{username}` for a signed-in viewer (the per-viewer page),
 * `/p/{username}` for a guest (the ISR page that reads no session). The segment is passed on as it came (still
 * percent-encoded); the page validates and canonicalises it (renamed handle → 308, unknown → not found). Any other
 * path → null.
 */
export function profileRewrite(pathname: string, signedIn: boolean): string | null {
  const m = PROFILE_PATH.exec(pathname);
  if (!m || !m[1]) return null;
  return `${signedIn ? "/u" : "/p"}/${m[1]}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Membership pages a non-member (or a lapsed or paused member) may open (§11.1). Every other `/settings/*` section and
// the own-profile bulk actions need a membership; their pages send a non-member to NON_MEMBER_SETTINGS_TARGET.

export const NON_MEMBER_ALLOWED: readonly string[] = [
  "/settings",
  "/settings/account",
  "/settings/connected",
  "/settings/membership",
  "/profile/edit",
];

export const NON_MEMBER_SETTINGS_TARGET = "/settings/account";

/** Whether a non-member may open this page (trailing slash ignored; exact paths only). */
export function nonMemberAllowed(pathname: string): boolean {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return NON_MEMBER_ALLOWED.includes(p);
}

// ---------------------------------------------------------------------------------------------------------------------
// `md.paused` (D6, §11.4): inside a pause window the claims say `entitled: false, paused: true`. The member gate would
// send that member to /pricing?reason=ended; a paused member resumes from the membership page instead.

export const PAUSED_TARGET = "/settings/membership";

/** The claims fields this rule reads (structural: `paused` is written by the P10 claims sync, WP4). */
export type PausedClaims = { entitled?: unknown; paused?: unknown; role?: unknown } | null | undefined;

/** `/settings/membership` for a paused, non-admin member on a member page; otherwise null. */
export function pausedTarget(md: PausedClaims, cls: RouteClass): string | null {
  if (cls !== "member" || !md || typeof md !== "object") return null;
  if (md.paused !== true || md.entitled === true || md.role === "ADMIN") return null;
  return PAUSED_TARGET;
}

// ---------------------------------------------------------------------------------------------------------------------
// The one P10 call in middleware.ts.

export type P10EdgeInput = {
  pathname: string;
  cls: RouteClass;
  signedIn: boolean;
  md: PausedClaims;
  /** `memberGateEnabled(env)` (rules.ts): the paused rule is part of the member gate and follows its switch. */
  memberGate: boolean;
  /** `accountV3AtEdge(env)`. */
  accountV3: boolean;
};

export type P10EdgeAction = { rewrite: string } | { redirect: string } | null;

/**
 * Off (`accountV3 === false`) → null for every request, so middleware behaves exactly as before P10. On: the profile
 * rewrite for `/@{username}`, then the paused member's redirect to the membership page.
 */
export function p10EdgeRule(input: P10EdgeInput): P10EdgeAction {
  if (!input.accountV3) return null;
  const rewrite = profileRewrite(input.pathname, input.signedIn);
  if (rewrite) return { rewrite };
  if (input.signedIn && input.memberGate) {
    const redirect = pausedTarget(input.md, input.cls);
    if (redirect) return { redirect };
  }
  return null;
}
