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
//   its first segment (the site section) is kept, and only when it is such a word; everything after it is `[id]`.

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

/** A missing page: the section only, `/u/jane-doe` → `/u/[id]`, `/blog/a/b` → `/blog/[id]/[id]`. */
export function notFoundTemplateOf(pathname: string): string {
  const parts = segmentsOf(pathname);
  if (parts.length === 0) return "/";
  return `/${parts.map((seg, i) => (i === 0 && STATIC_SEGMENT.test(seg) ? seg : "[id]")).join("/")}`;
}
