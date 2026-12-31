// What ReplayChess stores in the browser, by consent category (phase-11 plan §8.5, §4 S21, §11 "Consent"; owner WP-G).
// One list for three readers: the withdraw path (lib/consent/apply.ts deletes the `analytics` entries), the cookie
// policy page (`/cookies`, WP-B renders this table), and cookie-inventory.test.ts, which checks every name the app
// writes is listed and that only the essential category is set without consent.
//
// `name` is exact, or a prefix when it ends in `*`. Lifetimes are what the code sets (or the vendor's default).

export type ConsentCategory = "essential" | "analytics" | "replay" | "marketing";
export type StorageKind = "cookie" | "localStorage" | "sessionStorage";

export type InventoryEntry = {
  name: string;
  kind: StorageKind;
  category: ConsentCategory;
  /** Who sets it. */
  provider: "ReplayChess" | "Clerk" | "PostHog" | "Sentry";
  purpose: string;
  lifetime: string;
};

export const COOKIE_INVENTORY: readonly InventoryEntry[] = [
  // ── Essential: always on, set without consent ─────────────────────────────────────────────────────────────────
  { name: "__session", kind: "cookie", category: "essential", provider: "Clerk", purpose: "Keeps you signed in (a short-lived session token).", lifetime: "60 seconds, renewed while you use the site" },
  { name: "__session_*", kind: "cookie", category: "essential", provider: "Clerk", purpose: "The same session token, per site instance.", lifetime: "60 seconds, renewed" },
  { name: "__client_uat", kind: "cookie", category: "essential", provider: "Clerk", purpose: "Tells the site whether you are signed in.", lifetime: "1 year" },
  { name: "__client_uat_*", kind: "cookie", category: "essential", provider: "Clerk", purpose: "The same flag, per site instance.", lifetime: "1 year" },
  { name: "__clerk_db_jwt*", kind: "cookie", category: "essential", provider: "Clerk", purpose: "Sign-in on development and preview sites only.", lifetime: "1 year" },
  { name: "rc_consent", kind: "cookie", category: "essential", provider: "ReplayChess", purpose: "Remembers your cookie choices.", lifetime: "1 year" },
  { name: "rc_onb", kind: "cookie", category: "essential", provider: "ReplayChess", purpose: "Lets you into the app right after you finish setting up, before your sign-in refreshes.", lifetime: "2 minutes" },
  { name: "rc_onb_next", kind: "cookie", category: "essential", provider: "ReplayChess", purpose: "Where to continue after setup.", lifetime: "Until setup ends" },
  { name: "rc_act", kind: "cookie", category: "essential", provider: "ReplayChess", purpose: "Lets you into the app right after you start a membership, before your sign-in refreshes.", lifetime: "2 minutes" },
  { name: "rc_lichess_pkce", kind: "cookie", category: "essential", provider: "ReplayChess", purpose: "Protects the Lichess connection step.", lifetime: "10 minutes" },
  { name: "rc_pv", kind: "cookie", category: "essential", provider: "ReplayChess", purpose: "Which version of your synced settings this browser already holds, so pages load them without a flash.", lifetime: "1 year" },
  { name: "theme", kind: "localStorage", category: "essential", provider: "ReplayChess", purpose: "Your light or dark theme.", lifetime: "Until you clear it" },
  { name: "rc-*", kind: "localStorage", category: "essential", provider: "ReplayChess", purpose: "Your app preferences and unsent work (board settings, shortcuts, banners you closed, training answers waiting to sync).", lifetime: "Until you clear it" },
  { name: "rc:*", kind: "localStorage", category: "essential", provider: "ReplayChess", purpose: "Sound and narration settings, and when to remind you about installing the app.", lifetime: "Until you clear it" },
  { name: "rc.*", kind: "localStorage", category: "essential", provider: "ReplayChess", purpose: "Whether you have finished a game on this device (the install reminder waits for it).", lifetime: "Until you clear it" },
  { name: "rc:*", kind: "sessionStorage", category: "essential", provider: "ReplayChess", purpose: "Whether this visit was counted for the install reminder, and the share link made for a game in this tab.", lifetime: "Until you close the tab" },
  { name: "rc.*", kind: "sessionStorage", category: "essential", provider: "ReplayChess", purpose: "Short-lived state for this tab: unsent form drafts, update and error-recovery reloads, and a sign-out in progress.", lifetime: "Until you close the tab" },
  { name: "chess-*", kind: "localStorage", category: "essential", provider: "ReplayChess", purpose: "The game you are playing, so a reload does not lose it.", lifetime: "Until the game ends" },
  // ── Analytics: only after you allow it; deleted when you switch it off ────────────────────────────────────────
  { name: "ph_*", kind: "cookie", category: "analytics", provider: "PostHog", purpose: "Counts visits and which pages are used, without your name or email.", lifetime: "1 year" },
  { name: "ph_*", kind: "localStorage", category: "analytics", provider: "PostHog", purpose: "The same, kept in the browser.", lifetime: "Until you switch analytics off" },
  { name: "ph_*", kind: "sessionStorage", category: "analytics", provider: "PostHog", purpose: "The current visit.", lifetime: "Until you close the tab" },
  { name: "__ph_opt_in_out_*", kind: "localStorage", category: "analytics", provider: "PostHog", purpose: "Whether analytics may record.", lifetime: "Until you switch analytics off" },
  { name: "rc_ft", kind: "cookie", category: "analytics", provider: "ReplayChess", purpose: "Which campaign link or website brought you here (first visit only).", lifetime: "30 days" },
  // ── Error replay: only after you allow it ───────────────────────────────────────────────────────────────────
  { name: "sentryReplaySession", kind: "sessionStorage", category: "replay", provider: "Sentry", purpose: "Records the page when something breaks, without what you type.", lifetime: "Until you close the tab" },
  // ── Marketing: nothing today (no ad tags exist) ─────────────────────────────────────────────────────────────
];

/** Whether `key` is covered by an entry's exact name or `prefix*`. */
export function entryMatches(entry: Pick<InventoryEntry, "name">, key: string): boolean {
  return entry.name.endsWith("*") ? key.startsWith(entry.name.slice(0, -1)) : key === entry.name;
}

/** The category of a stored key, or null when the inventory does not list it. */
export function categoryOf(key: string, kind: StorageKind): ConsentCategory | null {
  const hit = COOKIE_INVENTORY.find((e) => e.kind === kind && entryMatches(e, key));
  return hit?.category ?? null;
}

export function inventoryByCategory(category: ConsentCategory): InventoryEntry[] {
  return COOKIE_INVENTORY.filter((e) => e.category === category);
}
