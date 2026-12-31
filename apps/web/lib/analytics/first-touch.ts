// The first page of this tab, held in memory only (fix-r28). A campaign link's `utm_*` parameters are in the URL of
// the page the visitor lands on; by the time they answer the consent bar they may have moved on (a client-side
// navigation keeps the tab but changes the URL). instrumentation-client.ts remembers the landing URL here at page
// start; lib/consent/apply.ts writes it to the `rc_ft` cookie only once the visitor allows analytics. Nothing is
// written to a cookie or to storage before that, and nothing is sent: a declined or unanswered bar leaves it in memory
// until the tab closes. (`document.referrer` needs no copy: it keeps the first referrer for the document's life.)
export type Landing = { pathname: string; search: string; referrer: string };

let landing: Landing | null = null;

/** Remembers the first page once (later calls keep the first). */
export function rememberLanding(next: Landing): void {
  landing ??= { pathname: next.pathname, search: next.search, referrer: next.referrer };
}

/** The remembered first page of this tab, or null (nothing remembered: a server render, a unit test). */
export function rememberedLanding(): Landing | null {
  return landing;
}

/** Test seam. */
export function resetLandingForTests(): void {
  landing = null;
}
