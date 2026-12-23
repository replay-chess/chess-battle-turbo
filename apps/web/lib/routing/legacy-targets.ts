// fix-r14b item 5 (staging ba5b27d0: `/tournaments/<id>` → `/t/<id>`, a 404 while `tournaments-v3` is off; `/membership` →
// `/settings/membership`, a 404 while `account-v3` is off). The two static rules sent every visitor to a page only the
// flag-on viewer has (and 308 in production, cached for good). They are page-level now, decided per viewer by these
// pure rules (lib/routing/legacy-targets.test.ts; test/qa/redirect-table.test.ts walks the whole table).

/** A tournament row as the `/tournaments/<id>` page finds it (by slug, else by legacy ref). */
export type TournamentLookup = { slug: string | null; referenceId: string; visibility: string } | null;

/**
 * `/tournaments/<id>`: `tournaments-v3` on → the arena page `/t/<slug>` when the row has a slug; off → the legacy room
 * `/tournament/<ref>` for a public legacy row; anything else is not a page (null → 404, as before P12).
 */
export function tournamentsIdTarget(row: TournamentLookup, tournamentsV3: boolean): string | null {
  if (!row || (!tournamentsV3 && row.visibility !== "PUBLIC")) return null;
  if (tournamentsV3) return row.slug ? `/t/${encodeURIComponent(row.slug)}` : null;
  return `/tournament/${encodeURIComponent(row.referenceId)}`;
}

/** `/membership`: the settings page with `account-v3`, the pricing page (the membership offer) without it. */
export function membershipTarget(accountV3: boolean, search: string): string {
  return `${accountV3 ? "/settings/membership" : "/pricing"}${search}`;
}
