// Where the accept page was opened from (phase-09 plan §4.5 focus rule). Pure apart from the browser defaults.

/**
 * The link was opened from outside (§4.5 "focus moves to Accept only when `document.referrer` is not this site"): this
 * page is the document's first load, and its referrer is another site or none (a link pasted into the address bar or
 * opened from a native chat app sends none; verify-2 UI #8). A client-side visit from inside the app keeps the focus.
 */
export function arrivedFromLink(doc: Pick<Document, "referrer"> = document, loc: Pick<Location, "origin" | "pathname"> = window.location, firstUrl: string | null = firstLoadUrl()): boolean {
  try {
    if (firstUrl !== null && new URL(firstUrl).pathname !== loc.pathname) return false;
    return !doc.referrer || new URL(doc.referrer).origin !== loc.origin;
  } catch {
    return false;
  }
}

function firstLoadUrl(): string | null {
  const nav = typeof performance !== "undefined" ? performance.getEntriesByType?.("navigation")[0] : undefined;
  return nav?.name ?? null;
}
