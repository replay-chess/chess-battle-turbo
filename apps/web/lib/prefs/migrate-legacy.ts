// One-time move of the pre-P10 device settings into the synced preferences (phase-10 plan §12.1 store row: legacy
// migration of `chess-battle-theme`, `chess-sound-muted`, `rc-single-key-shortcuts`). Runs when the app-wide store is
// created (<PrefsBootstrap>), once per member and browser (marker `rc:prefs:legacy:<userRef>`), and only for a member
// whose server document was never written (`version === 0`): a member who already saved preferences on another device
// keeps those. Each legacy value that differs from today's synced default becomes a local change, so the normal
// debounced PATCH carries it to the server. The old keys stay (the legacy screens behind the flag still read them).
import { SINGLE_KEY_STORAGE_KEY } from "@/lib/shell/prefs";
import { setSectionPref, type PrefsStorage, type PrefsStore, type SectionLeafPath } from "./store";

export const LEGACY_THEME_KEY = "chess-battle-theme";
export const LEGACY_MUTE_KEY = "chess-sound-muted";
export const LEGACY_SINGLE_KEY_KEY = SINGLE_KEY_STORAGE_KEY;

export function legacyMarkerKey(userRef: string): string {
  return `rc:prefs:legacy:${userRef}`;
}

/** The synced leaves the legacy keys stand for (only values that say something). */
export function legacyChanges(read: (key: string) => string | null): [SectionLeafPath, string | boolean][] {
  const out: [SectionLeafPath, string | boolean][] = [];
  const theme = read(LEGACY_THEME_KEY);
  if (theme === "light" || theme === "dark" || theme === "system") out.push(["appearance.theme", theme]);
  if (read(LEGACY_MUTE_KEY) === "true") out.push(["sound.board", false]);
  if (read(LEGACY_SINGLE_KEY_KEY) === "0") out.push(["appearance.singleKeyShortcuts", false]);
  return out;
}

/** Applies the legacy values once. Returns the leaves it changed. Never throws (blocked storage: nothing to move). */
export function migrateLegacyPrefs(store: PrefsStore, storage: PrefsStorage | null): SectionLeafPath[] {
  if (!storage) return [];
  try {
    const { userRef, version } = store.getState();
    const marker = legacyMarkerKey(userRef);
    if (storage.getItem(marker)) return [];
    storage.setItem(marker, "1");
    if (version !== 0) return [];
    const changed: SectionLeafPath[] = [];
    for (const [path, value] of legacyChanges((k) => storage.getItem(k))) {
      const before = store.getState().prefs;
      setSectionPref(store, path, value, storage);
      if (store.getState().prefs !== before) changed.push(path);
    }
    return changed;
  } catch {
    return [];
  }
}
