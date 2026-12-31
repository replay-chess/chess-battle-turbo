// Launch events (phase-13 plan §10.1; owner P13-G). One client event, consent-gated like every client event (the P11
// `track()` helper; nothing before analytics consent): `system_legacy_migrated`, sent once per device when the cutover
// cleaned a returning browser of the pre-launch site (its service worker's caches, its storage keys). Counts and a flag
// only: no key names, no URLs, no ids.
import { z } from "zod";

/** The pre-launch worker's runtime caches (apps/web/lib/launch/legacy-sw.ts LEGACY_CACHE_NAMES). */
export const LEGACY_CACHE_COUNT_MAX = 18;
/** The pre-launch storage keys the clean-up may remove (apps/web/lib/storage/migrate.ts LEGACY_STORAGE_KEYS). */
export const LEGACY_KEY_COUNT_MAX = 5;

export const launchClientEvents = {
  system_legacy_migrated: z
    .object({
      had_legacy_sw: z.boolean(),
      legacy_caches_deleted_count: z.number().int().min(0).max(LEGACY_CACHE_COUNT_MAX),
      legacy_keys_deleted_count: z.number().int().min(0).max(LEGACY_KEY_COUNT_MAX),
    })
    .strict(),
} as const;

export const launchEvents = { ...launchClientEvents } as const;
