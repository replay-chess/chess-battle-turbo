// One-time clean-up of the pre-launch site's browser storage (client data layer §6.5; phase-13 plan §3.1 row migrate,
// §4 S5, §10.1; interface check N4; owner P13-G). Runs on a NEXT_PUBLIC_LAUNCH_EDGE build only (components/launch/).
//
// - Removes, once per device (guard `rc:migrated:v1`), the legacy keys NO surface of this build reads any more. The plan's
//   list has five keys; four are still read today (LEGACY_KEYS_STILL_READ, N4), so only the rest are removed. The theme
//   and mute preferences are moved by lib/prefs/migrate-legacy.ts, not here. migrate.test.ts fails when a removed key
//   gains a reader or a kept key loses its last one (then it moves to the removed list).
// - Keeps a once-per-device marker (`rc:legacy-welcome:v1`) with what the cut-over removed (this clean-up and the service
//   worker's legacy eviction): the welcome toast shows once (never on a board page), and `system_legacy_migrated` is sent
//   once, through the consent-gated `track()`, as soon as analytics consent allows it.
// - The once-per-tab reload guard (`sessionStorage["rc:legacy-reloaded"]`) after the worker's eviction.
// Every storage access is wrapped: with storage blocked (private mode) nothing happens and nothing throws.
import type { EventProps } from "@repo/analytics";
import { track } from "@/lib/analytics/track";
import { analyticsAllowed } from "@/lib/consent/store";
import { productionRolloutOf } from "@/lib/flags/registry/p13";
import { isImmersivePath } from "@/lib/overlays/store";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The pre-launch site's localStorage keys (client data layer §6.5). */
export const LEGACY_STORAGE_KEYS = [
  "chess-user-store",
  "chess-data-store",
  "games_completed",
  "twitter_share_prompted",
  "twitter_share_snoozed_at",
] as const;

/** Legacy keys a surface of this build still reads or writes (N4): removing them would lose state, so they stay. */
export const LEGACY_KEYS_STILL_READ: Readonly<Record<string, string>> = {
  "chess-user-store": "lib/stores/useUserStore.ts persists the viewer mirror under it",
  games_completed: "the legacy game page counts finished games; TwitterShareBanner reads the count",
  twitter_share_prompted: "app/analysis/[gameId]/TwitterShareBanner.tsx",
  twitter_share_snoozed_at: "app/analysis/[gameId]/TwitterShareBanner.tsx",
};

/**
 * Kept keys whose every reader is a legacy surface the production rollout retires (verify-1 plan-completeness F11, the
 * N4 rule "remove a key once its reader is gone"): the legacy game page (game-v3) and the legacy analysis page and its
 * share banner (every /analysis/* URL 308s to the review with analysis-redirect on). `chess-user-store` has a live
 * reader (useUserStore) and stays everywhere.
 */
export const LEGACY_KEYS_RETIRED_BY: Readonly<Record<string, readonly string[]>> = {
  games_completed: ["game-v3", "analysis-redirect"],
  twitter_share_prompted: ["analysis-redirect"],
  twitter_share_snoozed_at: ["analysis-redirect"],
};

/** The keys a deployment removes: the unread ones, plus the kept ones its rollout retires. */
export function legacyKeysToRemove(rollout: ReadonlySet<string>): readonly string[] {
  return LEGACY_STORAGE_KEYS.filter((k) => !Object.hasOwn(LEGACY_KEYS_STILL_READ, k) || (LEGACY_KEYS_RETIRED_BY[k]?.every((f) => rollout.has(f)) ?? false));
}

/** What this build's clean-up removes (literal reads: Next inlines them; RC_LAUNCH_VARIANT from next.config.js `env`). */
export const LEGACY_KEYS_REMOVED: readonly string[] = legacyKeysToRemove(
  productionRolloutOf({
    NEXT_PUBLIC_APP_ENV: process.env.NEXT_PUBLIC_APP_ENV,
    NEXT_PUBLIC_LAUNCH_EDGE: process.env.NEXT_PUBLIC_LAUNCH_EDGE,
    RC_LAUNCH_VARIANT: process.env.RC_LAUNCH_VARIANT,
  }),
);

export const MIGRATED_KEY = "rc:migrated:v1";
export const WELCOME_KEY = "rc:legacy-welcome:v1";
export const RELOADED_KEY = "rc:legacy-reloaded";

const CACHES_MAX = 18;

/** The once-per-device marker. */
export type LegacyWelcome = {
  hadLegacySw: boolean;
  caches: number;
  keys: number;
  /** The toast: waiting for a page where it may show, or done. */
  toast: "pending" | "shown";
  /** `system_legacy_migrated` went out. */
  sent: boolean;
};

export function localStore(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function sessionStore(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Removes the legacy keys nothing reads, once per device. Resolves how many were there. */
export function migrateLegacyStorage(local: StorageLike | null): number {
  if (!local) return 0;
  try {
    if (local.getItem(MIGRATED_KEY)) return 0;
    let removed = 0;
    for (const key of LEGACY_KEYS_REMOVED) {
      if (local.getItem(key) !== null) {
        local.removeItem(key);
        removed++;
      }
    }
    local.setItem(MIGRATED_KEY, "1");
    return removed;
  } catch {
    return 0;
  }
}

function isWelcome(v: unknown): v is LegacyWelcome {
  if (!v || typeof v !== "object") return false;
  const w = v as Record<string, unknown>;
  return (
    typeof w.hadLegacySw === "boolean" &&
    Number.isInteger(w.caches) &&
    Number.isInteger(w.keys) &&
    (w.toast === "pending" || w.toast === "shown") &&
    typeof w.sent === "boolean"
  );
}

export function readWelcome(local: StorageLike | null): LegacyWelcome | null {
  try {
    const raw = local?.getItem(WELCOME_KEY);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    return isWelcome(v) ? v : null;
  } catch {
    return null;
  }
}

function writeWelcome(local: StorageLike | null, w: LegacyWelcome): void {
  try {
    local?.setItem(WELCOME_KEY, JSON.stringify(w));
  } catch {
    // storage blocked: the toast simply does not show
  }
}

/**
 * Records what the cut-over removed. Nothing removed and no marker yet → nothing written (null). A second clean-up on the
 * same device adds to the counts but never reopens a toast that was shown or resends the event.
 */
export function recordLegacyResult(local: StorageLike | null, found: { sw: boolean; caches: number; keys: number }): LegacyWelcome | null {
  const prev = readWelcome(local);
  if (!prev && !found.sw && found.caches === 0 && found.keys === 0) return null;
  const next: LegacyWelcome = {
    hadLegacySw: Boolean(prev?.hadLegacySw || found.sw),
    caches: Math.min(CACHES_MAX, (prev?.caches ?? 0) + found.caches),
    keys: Math.min(LEGACY_STORAGE_KEYS.length, (prev?.keys ?? 0) + found.keys),
    toast: prev?.toast ?? "pending",
    sent: prev?.sent ?? false,
  };
  writeWelcome(local, next);
  return next;
}

/** The toast shows once, on a page that is not a board page. */
export function welcomeToShow(local: StorageLike | null, pathname: string): LegacyWelcome | null {
  const w = readWelcome(local);
  return w && w.toast === "pending" && !isImmersivePath(pathname) ? w : null;
}

export function markWelcomeShown(local: StorageLike | null): void {
  const w = readWelcome(local);
  if (w) writeWelcome(local, { ...w, toast: "shown" });
}

export function legacyMigratedProps(w: LegacyWelcome): EventProps<"system_legacy_migrated"> {
  return { had_legacy_sw: w.hadLegacySw, legacy_caches_deleted_count: w.caches, legacy_keys_deleted_count: w.keys };
}

/**
 * Sends `system_legacy_migrated` once per device, once analytics consent allows it (until then the marker keeps it
 * pending and a later page load sends it). `send` and `allowed` are test seams.
 */
export function sendLegacyMigrated(
  local: StorageLike | null,
  send: (props: EventProps<"system_legacy_migrated">) => void = (props) => track("system_legacy_migrated", props),
  allowed: () => boolean = analyticsAllowed,
): boolean {
  const w = readWelcome(local);
  if (!w || w.sent) return false;
  try {
    if (!allowed()) return false;
  } catch {
    return false;
  }
  writeWelcome(local, { ...w, sent: true });
  send(legacyMigratedProps(w));
  return true;
}

/**
 * The once-per-tab reload after the worker's eviction: never on a board page (a game, a drill, a lesson…), never a second
 * time in this tab, never when the tab cannot remember it (storage blocked: a reload could loop).
 */
export function takeLegacyReload(session: StorageLike | null, pathname: string): boolean {
  if (isImmersivePath(pathname) || !session) return false;
  try {
    if (session.getItem(RELOADED_KEY)) return false;
    session.setItem(RELOADED_KEY, "1");
    return session.getItem(RELOADED_KEY) === "1";
  } catch {
    return false;
  }
}
