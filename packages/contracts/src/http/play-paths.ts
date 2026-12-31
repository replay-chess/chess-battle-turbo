// P9 paths, cache tags and limits (phase-09 plan §7.1, §7.4, §8.9, §8.10). Zod-free on purpose: client code imports these
// values directly, and a value import from a schema module (./challenges.ts, ./position-share.ts, ./preferences.ts)
// would keep that module, and zod with it, in the production client bundle (lib/api/schema.ts, AP-12). The schema
// modules re-export everything here, so server code may import from either.

// ── Challenges (§7.1 CHL-1…5, §8.9) ─────────────────────────────────────────────────────────────────────────────────
/** A link expires this long after creation. */
export const CHALLENGE_TTL_HOURS = 24;
/** Open links per creator; creating one more auto-cancels the oldest. */
export const CHALLENGE_OPEN_MAX = 5;
/** Durable daily create cap, counted from `challenges` rows inside the create statement (AP-11). */
export const CHALLENGE_DAILY_CAP = 50;
/** Closed rows are pruned this long after creation (HOUSEKEEPING slice). */
export const CHALLENGE_PRUNE_AFTER_DAYS = 30;
/** CHL-1 burst limit. */
export const CHALLENGE_CREATE_LIMIT = { bucket: "challenge-create", limit: 10, windowSec: 60, by: "user" } as const;
/** CHL-3 burst limit. */
export const CHALLENGE_ACCEPT_LIMIT = { bucket: "challenge-accept", limit: 10, windowSec: 60, by: "user" } as const;
/** CHL-4, CHL-5 and SP-3 (decline, cancel, revoke): one shared bucket. */
export const PLAY_WRITE_LIMIT = { bucket: "play-write", limit: 30, windowSec: 60, by: "user" } as const;
/** CHL-2's CDN window: the share page's `staleTime` matches it (§5.2). */
export const CHALLENGE_CDN_MAX_AGE_SEC = 10;

/** The ISR / data-cache tag and the `Vercel-Cache-Tag` of one challenge (CHL-2, the accept page, OG-1). */
export function challengeCacheTag(code: string): string {
  return `challenge:${code}`;
}
/** The invitee's page. */
export function challengeJoinPath(code: string): string {
  return `/join/${code}`;
}
/** The creator's share page. */
export function challengeSharePath(code: string): string {
  return `/play/friend/${code}`;
}
/** OG-1. */
export function challengeImagePath(code: string): string {
  return `/og/challenge/${code}`;
}
/** `/internal/emit` dedupe key of `challenge:accepted` / `challenge:declined` (§7.4). */
export function challengeEmitDedupeKey(code: string, event: "challenge:accepted" | "challenge:declined"): string {
  return `chl:${code}:${event}`;
}

// ── Shared positions (§7.1 SP-1…3, §8.10) ───────────────────────────────────────────────────────────────────────────
/** A note as typed (the dialog's limit); the server sanitises and trims it to SHARE_NOTE_MAX. */
export const SHARE_NOTE_INPUT_MAX = 400;
/** A stored note. */
export const SHARE_NOTE_MAX = 140;
/** Durable daily cap per member, counted from `shares` (`shares_owner_created_idx`). */
export const POSITION_SHARE_DAILY_CAP = 20;
/** SP-1 burst limit (`share-burst`; P3's review shares use `share-create`). */
export const POSITION_SHARE_CREATE_LIMIT = { bucket: "share-burst", limit: 5, windowSec: 60, by: "user" } as const;
/** SP-2's CDN window (purged on revoke) and the page's data-cache window. */
export const POSITION_SHARE_CDN_MAX_AGE_SEC = 3_600;
export const POSITION_SHARE_CDN_SWR_SEC = 86_400;
/** The client's `staleTime` of SP-2 (§5.2). */
export const POSITION_SHARE_STALE_MS = 5 * 60_000;
/** The default clock a play CTA on a shared position starts with (5+0). */
export const POSITION_SHARE_DEFAULT_TC = { initialSeconds: 300, incrementSeconds: 0 } as const;

/** The public page. */
export function positionSharePath(code: string): string {
  return `/s/${code}`;
}
/** OG-2 with its cache-busting version. */
export function positionShareImagePath(code: string, imageVersion: number): string {
  return `/og/position/${code}?v=${imageVersion}`;
}

// ── Preferences (§7.1 ME-3a/b, §5.3, §5.4) ──────────────────────────────────────────────────────────────────────────
/** `user_settings.prefs` stays within this many bytes of JSON (the PATCH answer budget, §9.4). */
export const PREFS_MAX_BYTES = 4_096;
/** The hub writes prefs this long after the last change (§5.3). */
export const PREFS_PATCH_DEBOUNCE_MS = 500;
/** The client's `staleTime` of ME-3a (§5.2). */
export const PREFS_STALE_MS = 5 * 60_000;
/** The `BroadcastChannel` sibling tabs share prefs and their version on (§5.4). */
export const PREFS_BROADCAST_CHANNEL = "rc-prefs";
/** ME-3b's burst limit (P10 reuses the bucket, consistency fix 9.8). */
export const PREFS_WRITE_LIMIT = { bucket: "prefs", limit: 120, windowSec: 60, by: "user" } as const;
