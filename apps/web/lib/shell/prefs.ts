import { useSyncExternalStore } from "react";
import { onAppStoreChange, peekAppPrefsStore, setSectionPref } from "@/lib/prefs/store";

// "Single-Key Shortcuts" preference (SPEC 8.2 ShortcutsDialog). Stored as "0"/"1"
// in localStorage, default on. Phase 9 moves the switch to Settings › Board.
// Phase 10 (plan §7.2 `appearance.singleKeyShortcuts`): with the app-wide preferences store mounted (`account-v3`),
// the synced leaf is the authority (the old key moved in once, lib/prefs/migrate-legacy.ts) and the switch writes it;
// without the store the device key works exactly as before.

export const SINGLE_KEY_STORAGE_KEY = "rc-single-key-shortcuts";

/** Default on: only "0" turns single keys off. */
export function parseSingleKeyPref(value: string | null): boolean {
  return value !== "0";
}

const listeners = new Set<() => void>();
/** Used only when storage is blocked. */
let memoryValue: boolean | null = null;

function read(): boolean {
  try {
    return parseSingleKeyPref(window.localStorage.getItem(SINGLE_KEY_STORAGE_KEY));
  } catch {
    return true;
  }
}

export function setSingleKeyEnabled(enabled: boolean): void {
  const store = peekAppPrefsStore();
  if (store) {
    setSectionPref(store, "appearance.singleKeyShortcuts", enabled);
    for (const listener of listeners) listener();
    return;
  }
  try {
    window.localStorage.setItem(SINGLE_KEY_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Storage can be blocked (private mode); the switch then lasts for this page only.
    memoryValue = enabled;
  }
  for (const listener of listeners) listener();
}

function snapshot(): boolean {
  const store = peekAppPrefsStore();
  if (store) return store.getState().prefs.appearance.singleKeyShortcuts;
  return memoryValue ?? read();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === SINGLE_KEY_STORAGE_KEY || e.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  let unsubStore = peekAppPrefsStore()?.subscribe(listener) ?? null;
  const offAnnounce = onAppStoreChange(() => {
    unsubStore?.();
    unsubStore = peekAppPrefsStore()?.subscribe(listener) ?? null;
    listener();
  });
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
    unsubStore?.();
    offAnnounce();
  };
}

/** Server snapshot true (on). */
export function useSingleKeyShortcuts(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => true);
}

/** Non-hook read for event handlers. */
export function singleKeyEnabledNow(): boolean {
  if (typeof window === "undefined") return true;
  return snapshot();
}
