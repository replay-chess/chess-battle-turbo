// Phase 8 route classes (phase-08 plan §7.2 "Middleware" variant B, §11 rows "Public vs member" and "CDN safety";
// IC §0.6, §0.10, §4.1). Pure data; the classifier is ./index.ts.
//
// Variant B, through data only (middleware.ts is frozen; the plan's matcher-line edit, variant A, waits for the
// stage-B Firewall decision OD-14):
// - `noClerkApi`: the cookie-free catalogue reads CAT-1…6. `/api/legends` is EXACT: `/api/legends/search`, `/create`
//   and `/<id>` are P1's admin routes and keep Clerk (class `api`) until P12 deletes them. Every `/api/openings/*` and
//   `/api/positions/*` route is a public CAT read, so Clerk never runs there and no auth cookie or `Vary: Cookie`
//   reaches a CDN-cached response. `/api/legacy/pickers` (FIX-1, the legacy /play pickers' public read) is exact too. (P1's `/api/position/<ref>`, singular, is not matched: segment boundary.)
//   `/api/catalog/*` (native N1, N2: a legend's detail, the lesson list) holds public catalogue reads only.
// - `staticPages` (class `public_static`, middleware skips Clerk as for P3's `/r/<code>`): the static public Learn
//   pages, which read no session (`revalidate = false`, no `headers()`/`cookies()`; member data comes from islands
//   calling Clerk-backed APIs). **Only while `LEARN_PUBLIC_V3=on`**: with the switch off the same URLs are rewritten
//   to the legacy pages, whose `(app)` layout reads the session through Clerk and therefore needs Clerk's middleware
//   (they keep P1's `public` class). `/position/<ref>` is then the redirect resolver (app/position/[referenceId]/
//   route.ts), public and session-free, instead of P1's member page; the positions sitemap is public either way.
// - member: `/play/legend/*` (S3/S14) and `/learn/lessons/*` (S7/S8). P1's `/learn(.*)` is public, so the lesson
//   pages need this newer, stricter pattern (route-map.md §5 row P8); `/play(.*)` is already member, restated so the
//   class does not depend on P1's list.
// - the legacy copies under `/legacy/*` (IC §4.1): public, as the URLs they used to answer, except the position page,
//   which stays a member page as `/position/<ref>` was.
//
// The switch is read from the build/start environment (`LEARN_PUBLIC_V3`, as config/rewrites/p08.mjs reads it for
// next.config.js): middleware sees the same value the rewrites were built with. A client bundle sees it unset
// and classifies the Learn URLs `public` instead of `public_static`; the session watcher treats both as public.
import type { RouteClassSet } from "./index";

/** The (learn) pages and the position resolver, session-free while the public Learn pages are on. */
export const LEARN_STATIC_PAGES: readonly string[] = [
  "/legends(.*)",
  "/openings(.*)",
  "/learn/legends",
  "/learn/openings(.*)",
  "/position(.*)",
];

/** The P8 lists for one value of the `LEARN_PUBLIC_V3` switch (exported for tests; production uses the lists below). */
export function p08RouteClasses(learnPublicOn: boolean): RouteClassSet {
  return {
    publicPages: ["/legacy(.*)"],
    memberPages: ["/play/legend(.*)", "/learn/lessons(.*)", "/legacy/position(.*)"],
    signedInPages: [],
    noClerkApi: ["/api/legends", "/api/openings(.*)", "/api/positions(.*)", "/api/catalog(.*)", "/api/legacy/pickers"],
    staticPages: ["/sitemap-positions.xml", ...(learnPublicOn ? LEARN_STATIC_PAGES : [])],
  };
}

/** config/rewrites/p08.mjs `learnPublicV3On`, kept local so this data file imports nothing at runtime. */
function learnPublicV3On(env: Readonly<Record<string, string | undefined>>): boolean {
  return (env.LEARN_PUBLIC_V3 ?? "").trim() === "on";
}

const lists = p08RouteClasses(learnPublicV3On(process.env));

export const publicPages: readonly string[] = lists.publicPages;

export const staticPages: readonly string[] = lists.staticPages ?? [];

export const memberPages: readonly string[] = lists.memberPages;

export const signedInPages: readonly string[] = lists.signedInPages;

export const noClerkApi: readonly string[] = lists.noClerkApi;
