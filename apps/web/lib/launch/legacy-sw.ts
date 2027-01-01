// What the service worker and the page share about the legacy (pre-launch) service worker (phase-13 plan §4 S5, D13;
// facts table "The live site's sw.js has skipWaiting + clientsClaim and 18 Workbox caches"). Constants, a
// parser and the update request: imported by worker/legacy-evict.ts and by the page-side welcome (components/launch/), so neither imports the
// other.

/** The 18 runtime caches of the live site's Workbox service worker (next-pwa's default runtimeCaching). */
export const LEGACY_CACHE_NAMES = [
  "apis",
  "pages",
  "pages-rsc",
  "pages-rsc-prefetch",
  "start-url",
  "next-data",
  "next-image",
  "next-static-js-assets",
  "static-js-assets",
  "static-style-assets",
  "static-font-assets",
  "static-image-assets",
  "static-audio-assets",
  "static-video-assets",
  "static-data-assets",
  "cross-origin",
  "google-fonts-stylesheets",
  "google-fonts-webfonts",
] as const;

/**
 * Legacy names the new worker also uses for its own runtime routes (config/pwa/p11.mjs; legacy-evict.test.ts checks the
 * two agree). Their presence proves nothing about a legacy worker, so only the other names mark a legacy browser.
 */
export const SHARED_CACHE_NAMES: readonly string[] = ["next-image", "static-image-assets", "google-fonts-webfonts"];

/** Names only the legacy worker ever created: one of them in Cache Storage means a legacy service worker ran here. */
export const LEGACY_MARKER_NAMES: readonly string[] = LEGACY_CACHE_NAMES.filter((n) => !SHARED_CACHE_NAMES.includes(n));

/** The message the new worker posts to every window after the eviction. */
export const LEGACY_EVICTED = "LEGACY_EVICTED";

/**
 * The worker also leaves a note in Cache Storage (a page may not be listening yet when the message is posted, e.g. while
 * it hydrates); the page reads it, acts once and deletes the cache. Not a legacy name and never routed.
 */
export const LEGACY_NOTE_CACHE = "rc-legacy-evicted";
export const LEGACY_NOTE_URL = "/__rc/legacy-evicted";

export type LegacyEvictedNote = { type: typeof LEGACY_EVICTED; deleted: number };

export function isLegacyEvictedNote(data: unknown): data is LegacyEvictedNote {
  if (!data || typeof data !== "object") return false;
  const m = data as { type?: unknown; deleted?: unknown };
  return m.type === LEGACY_EVICTED && typeof m.deleted === "number" && Number.isInteger(m.deleted) && m.deleted >= 0 && m.deleted <= LEGACY_CACHE_NAMES.length;
}

/**
 * Asks the browser to fetch `/sw.js` now, while the legacy worker still controls this browser. Chromium checks for a
 * new worker by itself only once the page's network is almost quiet (at most two requests in flight for 0.5 s), so a
 * page with three requests held open (bot-protection probes that never finish, long polls) never gets the new worker,
 * and the legacy caches stay until the visitor leaves it (CI run 53052466359, a member on /game/<ref>). Never throws;
 * false when there is no registration or the check failed (the browser's own check still follows a navigation).
 */
export async function requestNewWorker(container: Pick<ServiceWorkerContainer, "getRegistration"> | undefined): Promise<boolean> {
  try {
    const registration = await container?.getRegistration("/");
    if (!registration) return false;
    await registration.update();
    return true;
  } catch {
    return false;
  }
}
