"use client";
// <PrefsRoot> (phase-10 plan D5, §5.2 "Store seeding" / "Change a control" / "Other devices", §5.3): the app-wide
// preferences store and its sync for one signed-in tab, mounted once by <PrefsBootstrap> in the (app) layout while
// `account-v3` is on. It renders nothing. At mount:
//
//   - creates the tab's store (lib/prefs/store.ts `getAppPrefsStore`: the server seed, then localStorage on top) and
//     moves the pre-P10 device settings in once (./migrate-legacy.ts);
//   - starts the sync engine (./sync.ts) with the plan's retries (1 s, 3 s, 9 s), the `prefs` mutation path
//     (features/play/api/prefs.ts) and BroadcastChannel('rc-prefs'); every adopted server version is written to the
//     `rc_pv` cookie so the next server render can skip the inline document (./bootstrap.ts);
//   - applies every change to `<html>` in the same frame (./apply-css.ts) and keeps next-themes and
//     `appearance.theme` in step both ways (the palette's theme toggle writes the preference too);
//   - listens to `prefs:updated` on the user room when a socket is up (lib/realtime/handlers/prefs.ts), flushes on
//     `pagehide` / hidden, and retries on `online`;
//   - reports the save status for the Settings pill (`usePrefsSyncStatus`) and `settings_changed` per flush.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import { useQueryClient } from "@tanstack/react-query";
import type { PrefsData } from "@repo/contracts/http/preferences";
import { PREFS_SYNC_RETRY_MS } from "@repo/contracts/http/preferences.plain";
import { fetchPrefs, patchPrefsRequest } from "@/features/play/api/prefs";
import { settingsChangedEvents, trackSettings } from "@/features/settings/telemetry";
import { qk } from "@/lib/api/keys";
import { onRealtimeBooted } from "@/lib/realtime/connection";
import { attachAppPrefsEvents, detachAppPrefsEvents, type PrefsEventTarget } from "@/lib/realtime/handlers/prefs";
import { applyPrefsToDocument } from "./apply-css";
import { prefsCookieString } from "./bootstrap";
import { remoteSyncTarget } from "./remote-telemetry";
import { migrateLegacyPrefs } from "./migrate-legacy";
import { browserStorage, dropAppPrefsStore, getAppPrefsStore, peekAppPrefsStore, setSectionPref, type PrefsSeed } from "./store";
import { browserPrefsChannel, createPrefsSync, type PrefsSync, type PrefsSyncStatus } from "./sync";

// ── The save status (one per tab) ─────────────────────────────────────────────────────────────────────────────────
let status: PrefsSyncStatus = { state: "idle" };
const statusListeners = new Set<() => void>();
let appSync: PrefsSync | null = null;

function setStatus(next: PrefsSyncStatus): void {
  status = next;
  for (const l of statusListeners) l();
}

/** The Settings save pill's input (idle on the server and before the root mounted). */
export function usePrefsSyncStatus(): PrefsSyncStatus {
  return useSyncExternalStore(
    (l) => {
      statusListeners.add(l);
      return () => {
        statusListeners.delete(l);
      };
    },
    () => status,
    () => IDLE,
  );
}
const IDLE: PrefsSyncStatus = { state: "idle" };

/** The pill's Retry (and the `online` event). */
export function retryPrefsSync(): void {
  void appSync?.retry();
}

/** The tab's app-wide sync, for pages that boot the socket after the root mounted (<PrefsRealtime/>). */
export function getAppPrefsSync(): PrefsSync | null {
  return appSync;
}

let appTarget: PrefsEventTarget | null = null;
/** The realtime target of the tab's sync (the sync wrapped with `prefs_synced_remote`), for <PrefsRealtime/>. */
export function getAppPrefsTarget(): PrefsEventTarget | null {
  return appTarget;
}

/** Set on <html> while this tab's synced store is mounted (sibling-tab messages are heard from then on). */
export const PREFS_READY_ATTR = "data-prefs-ready";

function writeCookie(userRef: string, version: number): void {
  try {
    document.cookie = prefsCookieString(userRef, version);
  } catch {
    // The cookie only saves the next render some bytes.
  }
}

export function PrefsRoot({ userRef, seed }: { userRef: string; seed: PrefsSeed }) {
  const queryClient = useQueryClient();
  const { theme, setTheme } = useTheme();
  const seedRef = useRef(seed);
  const setThemeRef = useRef(setTheme);
  useEffect(() => {
    setThemeRef.current = setTheme;
  });

  useEffect(() => {
    const storage = browserStorage();
    const store = getAppPrefsStore(userRef, seedRef.current, storage);
    migrateLegacyPrefs(store, storage);
    let failedReported = false;
    let lastServerAt: string | null = null;
    const sync = createPrefsSync(store, {
      send: (body) => patchPrefsRequest(body),
      fetch: () => fetchPrefs(),
      channel: browserPrefsChannel,
      storage,
      retryMs: PREFS_SYNC_RETRY_MS,
      onServer: (data) => {
        lastServerAt = data.updatedAt ?? null;
        queryClient.setQueryData<PrefsData>(qk.prefs(), (cur) => (cur && cur.version > data.version ? cur : data));
        writeCookie(userRef, data.version);
      },
      onStatus: (next) => {
        setStatus(next);
        if (next.state === "failed" && !failedReported) {
          failedReported = true;
          trackSettings("settings_sync_failed", { attempts: next.attempts });
        }
        if (next.state === "saved") failedReported = false;
      },
      onSaved: (paths) => {
        for (const ev of settingsChangedEvents(paths)) if (ev.keys.length) trackSettings("settings_changed", ev);
      },
    });
    appSync = sync;
    writeCookie(userRef, store.getState().version);

    // Same-frame application of every change (and the initial state, in case the bootstrap had no data).
    let lastTheme = store.getState().prefs.appearance.theme;
    applyPrefsToDocument(store.getState().prefs);
    const unsubscribe = store.subscribe((next, prev) => {
      if (next.prefs === prev.prefs) return;
      applyPrefsToDocument(next.prefs);
      const t = next.prefs.appearance.theme;
      if (t !== lastTheme) {
        lastTheme = t;
        setThemeRef.current(t);
      }
    });
    setThemeRef.current(lastTheme);

    // `prefs_synced_remote` (10 % sample) rides on the realtime target: a remote change that made this tab refetch.
    const remote = remoteSyncTarget(sync, { lastServerAt: () => lastServerAt, track: (lagMs) => trackSettings("prefs_synced_remote", { lagMs }) });
    appTarget = remote;
    attachAppPrefsEvents(remote);
    // A socket booted later (a soft navigation onto Home, a game, Settings) gets the same passive listener.
    const offBoot = onRealtimeBooted((rt) => attachAppPrefsEvents(remote, rt));
    const flush = () => void sync.flushNow();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const onOnline = () => void sync.retry();
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
    // This tab's store and sibling-tab channel are live (the rc_pv cookie is shared by every tab, so it cannot say so).
    document.documentElement.setAttribute(PREFS_READY_ATTR, "");
    return () => {
      document.documentElement.removeAttribute(PREFS_READY_ATTR);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
      unsubscribe();
      offBoot();
      detachAppPrefsEvents();
      flush();
      sync.dispose();
      if (appSync === sync) appSync = null;
      if (appTarget === remote) appTarget = null;
      dropAppPrefsStore();
    };
  }, [userRef, queryClient]);

  // next-themes → the preference: a theme chosen elsewhere (the palette, the legacy toggle) after mount.
  const previous = useRef(theme);
  useEffect(() => {
    if (theme === previous.current) return;
    previous.current = theme;
    const store = peekAppPrefsStore();
    if (!store || (theme !== "light" && theme !== "dark" && theme !== "system")) return;
    if (store.getState().prefs.appearance.theme !== theme) setSectionPref(store, "appearance.theme", theme);
  }, [theme]);

  return null;
}
