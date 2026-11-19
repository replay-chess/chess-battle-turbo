"use client";
// The local-first preferences store (phase-09 plan §5.3 hub row, §5.4 prefs row; client-data-layer §6.3 `usePrefs`).
// Phase 9 keeps the `play` section here (the hub's remembered tab, time control, bot strength, colours, Friend and
// Online options); Phase 10 grows it to the other sections.
//
// One vanilla Zustand store per <PrefsProvider> (never a module singleton: a server render must not share one member's
// prefs with another request). State:
//   base     the newest `play` section the server confirmed (a PATCH answer, a fetch, or a sibling tab's saved answer)
//   pending  this tab's changes the server has not confirmed yet (a value, or null = back to the hub default)
//   play     what the hub reads: base with pending on top (local-first: a change shows at once)
//   version  the `prefsVersion` base reflects (0 = no row yet); a `prefs:updated` with a higher version refetches
// The hub writes with `setPlayPref(key, value)`; WEB/lib/prefs/sync.ts sends the pending leaves 500 ms after the last
// change and tells sibling tabs over BroadcastChannel('rc-prefs').
//
// Persistence (best effort, try/catch: private mode and blocked storage still work): `localStorage['rc:prefs:v1']`
// holds `{u, base, pending, version, updatedAt}` for the signed-in member (`u` = their ref; another member's entry is
// ignored and replaced), so an unsent change survives a reload inside the debounce window and is sent on the next
// load. Values only, no tokens and nothing personal beyond the member's ref.
import { createContext, useContext } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { PlayPrefs, PlayPrefsPatch } from "@repo/contracts/http/preferences";

export type PlayKey = keyof PlayPrefs;

/** What the server render hands the provider (WEB/lib/data/prefs.ts `getPlayPrefs`), and what a fetch or PATCH answers. */
export type PrefsSeed = {
  play: PlayPrefs;
  version: number;
  updatedAt: string | null;
};

export interface PrefsState {
  userRef: string;
  base: PlayPrefs;
  pending: PlayPrefsPatch;
  play: PlayPrefs;
  version: number;
  updatedAt: string | null;
}

export type PrefsStore = StoreApi<PrefsState>;

export const PREFS_STORAGE_KEY = "rc:prefs:v1";

/** The storage the store persists to (window.localStorage in the browser; a Map-backed fake in tests). */
export type PrefsStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** `localStorage`, or null where it is missing or throws (SSR, private mode, blocked site data). */
export function browserStorage(): PrefsStorage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** base with the pending leaves on top (`null` removes the leaf: the hub default). */
export function effectivePlay(base: PlayPrefs, pending: PlayPrefsPatch): PlayPrefs {
  const out: Record<string, unknown> = { ...base };
  for (const [leaf, value] of Object.entries(pending)) {
    if (value === undefined) continue;
    if (value === null) delete out[leaf];
    else out[leaf] = value;
  }
  return out as PlayPrefs;
}

/** The pending leaves still unconfirmed after the server answered a PATCH that carried `sent`. */
export function ackPending(pending: PlayPrefsPatch, sent: PlayPrefsPatch): PlayPrefsPatch {
  const out: Record<string, unknown> = {};
  for (const [leaf, value] of Object.entries(pending)) {
    if (value === undefined) continue;
    // A leaf changed again while the PATCH was in flight keeps waiting for the next one.
    if (Object.prototype.hasOwnProperty.call(sent, leaf) && sent[leaf as PlayKey] === value) continue;
    out[leaf] = value;
  }
  return out as PlayPrefsPatch;
}

export function hasPending(state: Pick<PrefsState, "pending">): boolean {
  return Object.values(state.pending).some((v) => v !== undefined);
}

type Persisted = { u: string; base: PlayPrefs; pending: PlayPrefsPatch; version: number; updatedAt: string | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The persisted entry for this member, or null (missing, another member's, malformed, storage unavailable). */
export function readPersisted(storage: PrefsStorage | null, userRef: string): Persisted | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.u !== userRef) return null;
    if (!isRecord(parsed.base) || !isRecord(parsed.pending)) return null;
    const version = typeof parsed.version === "number" && Number.isInteger(parsed.version) && parsed.version >= 0 ? parsed.version : 0;
    const updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : null;
    return { u: userRef, base: parsed.base as PlayPrefs, pending: parsed.pending as PlayPrefsPatch, version, updatedAt };
  } catch {
    return null;
  }
}

export function writePersisted(storage: PrefsStorage | null, state: PrefsState): void {
  if (!storage) return;
  try {
    const value: Persisted = { u: state.userRef, base: state.base, pending: state.pending, version: state.version, updatedAt: state.updatedAt };
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Persistence is best effort.
  }
}

/** A store seeded from the server render (no storage read: the first client render must match the server's HTML). */
export function createPrefsStore(userRef: string, seed: PrefsSeed): PrefsStore {
  return createStore<PrefsState>(() => ({
    userRef,
    base: { ...seed.play },
    pending: {},
    play: { ...seed.play },
    version: seed.version,
    updatedAt: seed.updatedAt,
  }));
}

/**
 * After mount: the persisted entry of this member. A newer persisted base (another tab of this browser saved after the
 * server rendered) replaces the seed; its unsent leaves go back on top (sync.ts sends them). Returns true when there are
 * pending leaves to send.
 */
export function restorePersisted(store: PrefsStore, storage: PrefsStorage | null): boolean {
  const s = store.getState();
  const saved = readPersisted(storage, s.userRef);
  if (!saved) {
    writePersisted(storage, s);
    return hasPending(s);
  }
  const newer = saved.version > s.version;
  const base = newer ? saved.base : s.base;
  const pending = { ...saved.pending, ...s.pending };
  store.setState({
    base,
    pending,
    play: effectivePlay(base, pending),
    version: newer ? saved.version : s.version,
    updatedAt: newer ? saved.updatedAt : s.updatedAt,
  });
  writePersisted(storage, store.getState());
  return hasPending(store.getState());
}

/** A local change: shows at once, waits in `pending` for the debounced PATCH. `null` = back to the hub default. */
export function setPlayPref<K extends PlayKey>(store: PrefsStore, key: K, value: PlayPrefs[K] | null, storage: PrefsStorage | null = browserStorage()): void {
  const s = store.getState();
  const current = s.play[key];
  if (value === null ? current === undefined && s.pending[key] === undefined : current === value) return;
  const pending = { ...s.pending, [key]: value } as PlayPrefsPatch;
  store.setState({ pending, play: effectivePlay(s.base, pending) });
  writePersisted(storage, store.getState());
}

/**
 * A server document (a PATCH answer, a refetch, a sibling tab's saved answer). Ignored when older than what the store
 * holds. `sent` = the leaves of the PATCH this answers: they leave `pending` unless they changed again meanwhile.
 * Returns whether it was applied.
 */
export function applyServerPrefs(store: PrefsStore, seed: PrefsSeed, sent?: PlayPrefsPatch, storage: PrefsStorage | null = browserStorage()): boolean {
  const s = store.getState();
  if (seed.version < s.version) return false;
  const pending = sent ? ackPending(s.pending, sent) : s.pending;
  store.setState({ base: { ...seed.play }, pending, play: effectivePlay(seed.play, pending), version: seed.version, updatedAt: seed.updatedAt });
  writePersisted(storage, store.getState());
  return true;
}

/** A sibling tab's change that is not saved yet: shown here at once (its own tab sends it; the saved answer follows). */
export function applySiblingChange(store: PrefsStore, patch: PlayPrefsPatch): void {
  const s = store.getState();
  const base = effectivePlay(s.base, patch);
  store.setState({ base, play: effectivePlay(base, s.pending) });
}

// ── React ────────────────────────────────────────────────────────────────────────────────────────────────────────
export const PrefsContext = createContext<PrefsStore | null>(null);

/** The provider's store (WEB/lib/prefs/sync.ts <PrefsProvider>). Throws outside one: a hub without it is a bug. */
export function usePrefsStore(): PrefsStore {
  const store = useContext(PrefsContext);
  if (!store) throw new Error("usePrefsStore: no <PrefsProvider> above this component");
  return store;
}

/** The hub's remembered choices (base + this tab's unsent changes). */
export function usePlayPrefs(): PlayPrefs {
  return useStore(usePrefsStore(), (s) => s.play);
}

/** One remembered choice. */
export function usePlayPref<K extends PlayKey>(key: K): PlayPrefs[K] {
  return useStore(usePrefsStore(), (s) => s.play[key]);
}

/** The setter the hub calls on every change (`null` = back to the default). Sync is <PrefsProvider>'s job. */
export function useSetPlayPref(): <K extends PlayKey>(key: K, value: PlayPrefs[K] | null) => void {
  const store = usePrefsStore();
  return (key, value) => setPlayPref(store, key, value);
}
