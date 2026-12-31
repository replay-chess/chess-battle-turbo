// Route templates for Phase 11 telemetry and Sentry tags (plan §10, §11 "Telemetry minimisation": no names or free text
// in PostHog or Sentry). FIX-1 (verify-1 security F2): the 404 and 500 pages and the offline page used their own rule,
// which kept any segment without digits, so `/u/jane_doe_smith` left the browser as typed.
//
// - `routeTemplateOf` (500 page, Sentry `route_template`, offline page): P1's rule, the one `lib/analytics/system-events`
//   uses for `route_template` (kept here, not imported, so error pages do not load the endpoint registry): the second
//   segment of an id family becomes `[id]`, and every segment that is not a short lower-case word becomes `[id]`; plus
//   ref-looking words (a digit and 6+ characters, or 20+ characters) become `[id]` too. The unit test checks it never
//   keeps a segment P1's rule hides.
// - `notFoundTemplateOf` (the 404's `path_template`): a missing page's path is whatever someone typed or linked, so only
//   its first segment (the site section) is kept, and only when it is a section of the site (fix-r29: `/[unknown]`
//   otherwise); everything after it is `[id]`.

/** Families whose second segment is an id, a ref or a slug (P1's list). */
const DYNAMIC_FAMILIES: ReadonlySet<string> = new Set([
  "game",
  "profile",
  "join",
  "join-tournament",
  "position",
  "tournament",
  "legends",
  "openings",
  "analysis",
  "challenge",
  "blog",
]);

const STATIC_SEGMENT = /^[a-z][a-z0-9-]{0,39}$/;
const MAX_SEGMENTS = 6;

function segmentsOf(pathname: string): string[] {
  return pathname.split("?")[0]!.split("#")[0]!.split("/").filter(Boolean).slice(0, MAX_SEGMENTS);
}

/** A segment that looks like a ref or an id even though it is a lower-case word (`cm3x9q2k10001abcdefghij`, `rc-8f21k9`). */
const looksLikeRef = (seg: string) => (/\d/.test(seg) && seg.length >= 6) || seg.length >= 20;

/**
 * P1's rule, plus the ref check P11 had (`/review/<ref>` is not one of P1's families, and a cuid is a lower-case word):
 * `/game/abc123` → `/game/[id]`, `/u/jane_doe` → `/u/[id]`, `/review/cm3x…` → `/review/[id]`, `/train/bank` stays.
 * Never keeps a segment P1's rule hides (route-template.test.ts).
 */
export function routeTemplateOf(pathname: string): string {
  const parts = segmentsOf(pathname);
  if (parts.length === 0) return "/";
  const hidden = (seg: string, i: number) => (i === 1 && DYNAMIC_FAMILIES.has(parts[0]!)) || !STATIC_SEGMENT.test(seg) || looksLikeRef(seg);
  return `/${parts.map((seg, i) => (hidden(seg, i) ? "[id]" : seg)).join("/")}`;
}

/**
 * The site's own first path segments (the app/ directory's top-level routes). A 404's first segment is kept only when
 * it is one of these; anything else is something a visitor typed or an old link, never a route of ours.
 */
export const KNOWN_SECTIONS: ReadonlySet<string> = new Set([
  "about", "admin", "analysis", "api", "blog", "careers", "challenge", "checkout", "coach", "community", "contact",
  "cookies", "dev", "docs", "email", "game", "games", "help", "home", "how-we-grade", "join", "join-tournament", "learn",
  "legends", "licenses", "maintenance", "membership", "offline", "og", "onboarding", "openings", "p", "play", "position",
  "practice", "press", "pricing", "privacy", "profile", "queue", "r", "reset-password", "review", "s", "settings",
  "sign-in", "sign-out", "sign-up", "t", "terms", "tournament", "tournaments", "train", "u",
]); // prettier-ignore

/** The fixed template of a 404 outside every section of the site. */
export const UNKNOWN_PATH_TEMPLATE = "/[unknown]";

/**
 * A missing page: the section only, `/u/jane-doe` → `/u/[id]`, `/blog/a/b` → `/blog/[id]/[id]`. fix-r29: a path whose
 * first segment is not a section of the site is `/[unknown]`, whatever it is (`/nope` used to leave the browser as
 * typed: any short lower-case word was kept, and a typed word can be a name).
 */
export function notFoundTemplateOf(pathname: string): string {
  const parts = segmentsOf(pathname);
  if (parts.length === 0) return "/";
  if (!KNOWN_SECTIONS.has(parts[0]!)) return UNKNOWN_PATH_TEMPLATE;
  return `/${parts.map((seg, i) => (i === 0 ? seg : "[id]")).join("/")}`;
}
