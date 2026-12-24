// Route classes (plan phase-01 §7.6, P1-11). Pure: no Next, Clerk, env or clock access, so middleware (edge), server
// code and client code (the session guard's "is this a public page?") share one classifier. The one input from outside
// is the build-time constant `process.env.P11_KNOWN_PAGES` (P11, see knownPagesFrom), inlined by the bundler.
//
// Each phase owns one data file (`p01.ts`, later `p02.ts` …) with the lists below. To add or reclassify a route, a phase
// adds its file and one entry in PHASES; middleware.ts never changes. The newest phase that lists a path decides its
// class, so a later phase can move a P1 member page to public without editing p01.ts. REPO/docs/route-map.md §3 holds
// the concrete paths each class must cover; route-classes.test.ts checks the two agree.
import * as p01 from "./p01";
import * as p03 from "./p03";
import * as p05 from "./p05";
import * as p08 from "./p08";
import * as p09 from "./p09";
import * as p10 from "./p10";
import * as p11 from "./p11";
import * as p12 from "./p12";
import * as p14 from "./p14";

export type RouteClass = "scanner" | "public" | "public_static" | "member" | "signed_in" | "api" | "api_no_clerk";

export interface RouteClassSet {
  readonly publicPages: readonly string[];
  readonly memberPages: readonly string[];
  readonly signedInPages: readonly string[];
  readonly noClerkApi: readonly string[];
  /**
   * Public pages that never read a session (ISR snapshots served the same to everyone): middleware skips Clerk for
   * them as for `noClerkApi`, so a first visit is never sent through Clerk's handshake redirect (P3 `/r/<code>`; FIX-1).
   */
  readonly staticPages?: readonly string[];
}

/** Oldest first; add one line per phase file. */
const PHASES: readonly RouteClassSet[] = [p01, p03, p05, p08, p09, p10, p11, p12, p14];

/**
 * Probe paths no real route uses (CA AP-33): answered 404 before Clerk. No route ends in .php/.env/.git/.asp(x)/.bak/
 * .sql or starts with these prefixes. P11 (phase-11 plan §7.4 step 2) adds `/.well-known/*` except `security.txt` and
 * the apps' association files (`apple-app-site-association`, `assetlinks.json`: app/.well-known), and `/vendor`.
 */
export const SCANNER =
  /\.(php|env|git|aspx?|bak|sql)$|^\/(wp-|wordpress|\.git|\.env|cgi-bin|phpmyadmin)|^\/\.well-known\/(?!(security\.txt|apple-app-site-association|assetlinks\.json)$)|^\/vendor\b/i;

const ESCAPE = /[.*+?^${}()|[\]\\]/g;
const escape = (s: string) => s.replace(ESCAPE, "\\$&");
/** P10: ":name" stands for exactly one path segment ("/@:username", "/api/players/:username/games"). */
const PARAM = /:[A-Za-z][A-Za-z0-9]*/;
const escapeLiteral = (s: string) => s.split(PARAM).map(escape).join("[^/]+");

/** Strips one trailing slash ("/play/" → "/play"); "/" stays "/". */
export function normalizePath(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

/**
 * "/x" exact; "/x(.*)" = /x or anything below it (segment boundary: "/play(.*)" never matches /playlist);
 * "/x/(.*)" = anything below /x only; ":name" (P10) = exactly one segment ("/@:username" matches /@ann, not /@ann/x).
 * Any other regex syntax is rejected so a list can't hide a surprise.
 */
export function compilePattern(pattern: string): RegExp {
  if (!pattern.startsWith("/")) throw new Error(`route pattern must start with "/": ${pattern}`);
  let body: string;
  if (pattern.endsWith("/(.*)")) body = `${escapeLiteral(pattern.slice(0, -5))}/.*`;
  else if (pattern.endsWith("(.*)")) body = `${escapeLiteral(normalizePath(pattern.slice(0, -4)))}(?:/.*)?`;
  else body = escapeLiteral(normalizePath(pattern));
  if (/[()]/.test(pattern.replace(/\(\.\*\)$/, ""))) throw new Error(`unsupported route pattern: ${pattern}`);
  return new RegExp(`^${body}$`);
}

export type PathMatcher = (pathname: string) => boolean;

/** One matcher for a pattern list (normalises the trailing slash). */
export function matcherFor(patterns: readonly string[]): PathMatcher {
  const res = patterns.map(compilePattern);
  return (pathname) => {
    const p = normalizePath(pathname);
    return res.some((re) => re.test(p));
  };
}

interface CompiledSet {
  member: PathMatcher;
  signedIn: PathMatcher;
  public: PathMatcher;
  static: PathMatcher;
  noClerkApi: PathMatcher;
}

const compileSet = (s: RouteClassSet): CompiledSet => ({
  member: matcherFor(s.memberPages),
  signedIn: matcherFor(s.signedInPages),
  public: matcherFor(s.publicPages),
  static: matcherFor(s.staticPages ?? []),
  noClerkApi: matcherFor(s.noClerkApi),
});

const isApi = matcherFor(["/api(.*)", "/trpc(.*)"]);

/**
 * Phase 11 (WP-D request, INTEGRATE-3): the URL patterns of every page and route in `app/`, which `p11Webpack`
 * (config/build/p11.mjs, config/build/known-pages.mjs) defines as the JSON string `process.env.P11_KNOWN_PAGES` in the
 * server and edge compilations of NEXT_PUBLIC_PUBLIC_V3=on builds. Anything else (switch off, client bundles, tsx
 * tests) → null, and the classifier keeps today's behaviour exactly.
 */
export function knownPagesFrom(raw: string | undefined): PathMatcher | null {
  if (!raw) return null;
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list) || list.length === 0 || !list.every((x) => typeof x === "string")) return null;
    return matcherFor(list as string[]);
  } catch {
    return null;
  }
}

/**
 * Builds a classifier over phase sets (oldest first). Exported for tests; production code uses classify().
 * `knownPage` (P11, PUBLIC_V3 server/edge builds): a path no list names and no page or route of the app serves is
 * `public_static` — middleware lets it through without Clerk and Next answers the static root 404 (status 404) — instead
 * of the fail-closed `signed_in` (a signed-out `/nope` was sent to sign-in). A real but unlisted page stays `signed_in`.
 */
export function createClassifier(
  phases: readonly RouteClassSet[],
  knownPage: PathMatcher | null = null,
): (pathname: string) => RouteClass {
  const newestFirst = phases.map(compileSet).reverse();
  return (pathname) => {
    if (SCANNER.test(pathname)) return "scanner";
    if (isApi(pathname)) return newestFirst.some((s) => s.noClerkApi(pathname)) ? "api_no_clerk" : "api";
    for (const s of newestFirst) {
      // Within one phase the stricter class wins an accidental overlap.
      if (s.member(pathname)) return "member";
      if (s.signedIn(pathname)) return "signed_in";
      if (s.static(pathname)) return "public_static";
      if (s.public(pathname)) return "public";
    }
    if (knownPage && !knownPage(pathname)) return "public_static";
    // Plan §7.6 step 5: every page that is not listed public needs a session.
    return "signed_in";
  };
}

/** The class middleware acts on for a request path (pathname only, no query). */
export const classify: (pathname: string) => RouteClass = createClassifier(
  PHASES,
  // Not a deploy variable: a constant the bundler inlines (DefinePlugin, config/build/p11.mjs), so turbo never sees it.
  // eslint-disable-next-line turbo/no-undeclared-env-vars
  knownPagesFrom(process.env.P11_KNOWN_PAGES),
);
