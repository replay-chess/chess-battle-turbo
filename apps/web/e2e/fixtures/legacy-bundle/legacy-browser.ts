// Shared reads of a returning legacy browser (the legacy-client rehearsal; usable by legacy-sw.spec.ts): what is in
// Cache Storage, and which of the 18 legacy caches are still there. The cache names come from the new worker's own
// list (lib/launch/legacy-sw.ts), so the spec and the eviction can never disagree about them.
import type { Page } from "@playwright/test";
import { LEGACY_CACHE_NAMES, SHARED_CACHE_NAMES } from "../../../lib/launch/legacy-sw";

/** cache name → the URLs it holds. */
export function cacheContents(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).map((r) => r.url);
    return out;
  });
}

/**
 * Legacy caches still present: an old-only name at all, or a name the new worker shares (it may create it again)
 * still holding one of the old worker's `/__legacy/` entries.
 */
export async function legacyCachesLeft(page: Page): Promise<string[]> {
  const contents = await cacheContents(page);
  return LEGACY_CACHE_NAMES.filter((n) => n in contents && (!SHARED_CACHE_NAMES.includes(n) || contents[n]!.some((u) => u.includes("/__legacy/"))));
}

/** The old worker controls the page and has filled every one of its caches. */
export async function legacyWorkerInstalled(page: Page): Promise<boolean> {
  const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
  if (!controlled) return false;
  const names = Object.keys(await cacheContents(page));
  return LEGACY_CACHE_NAMES.every((n) => names.includes(n));
}
