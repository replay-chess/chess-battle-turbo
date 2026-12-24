"use client";
// The local-first preferences store (phase-09 plan §5.3 hub row, §5.4 prefs row; phase-10 plan D5, §5.2 "Change a
// control", §5.3; client-data-layer §6.3 `usePrefs`). Two tracks in one store, one PATCH:
//
//   play      Phase 9's section (the hub's remembered tab, clock, strength, colours): `base` (server-confirmed),
//             `pending` (this tab's unsent leaves, a value or null = back to the hub default) and `play` (base with
//             pending on top: what the hub reads).
//   sections  Phase 10's sections (board, pieces, sound, appearance, notifications), every leaf with a default:
//             `sectionsBase` (server-confirmed, defaults filled), `sectionsPending` (a deep patch of unsent leaves)
//             and `prefs` (base with pending on top: what the board, the sound engine, the theme and Settings read).
//   version   the `prefsVersion` both bases reflect (0 = no row yet); a `prefs:updated` with a higher version refetches.
//
// One vanilla Zustand store per <PrefsProvider> (the Play hub, demo screens) and ONE app-wide store per signed-in tab
// (`getAppPrefsStore`, mounted by <PrefsBootstrap> in the (app) layout when `account-v3` is on). The server never
// touches the app store (a server render must not share one member's prefs with another request): server components
// pass a seed, and `usePrefs` reads that seed as the server snapshot, so hydration matches the HTML.
//
// Persistence (best effort, try/catch: private mode and blocked storage still work): `localStorage['rc:prefs:v1']`
// holds `{u, base, pending, version, updatedAt, sections, sectionsPending}` for the signed-in member (`u` = their ref;
// another member's entry is ignored and replaced), so an unsent change survives a reload and is sent on the next load,
// and the pre-paint bootstrap (./bootstrap.ts) applies the board and theme before the first frame. Values only.
import { createContext, useContext, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { PlayPrefs, PlayPrefsPatch } from "@repo/contracts/http/preferences";
import { prefsSectionDefaults } from "@repo/contracts/http/preferences.plain";
import { getLeaf, leafPaths, mergePrefs, setLeaf, type PrefsDoc } from "./merge";

export type PlayKey = keyof PlayPrefs;

type Defaults = ReturnType<typeof prefsSectionDefaults>;
type Loosen<T> = T extends boolean ? boolean : T extends number ? number : T extends string ? T : { -readonly [K in keyof T]: Loosen<T[K]> };
type EnumOf<T> = T extends string ? string : never;
type Plain<T> = {
  -readonly [K in keyof T]: T[K] extends boolean ? boolean : T[K] extends number ? number : T[K] extends string ? EnumOf<T[K]> : Plain<T[K]>;
};

/**
 * Phase 10's sections as the store holds them (the zod-free mirror of PreferencesV1 minus `v`, `play` and `ai`: the
 * answer to the native apps' AI question has no control on the website, docs/native R16).
 */
export type SectionPrefs = Omit<Plain<Loosen<Defaults>>, "ai">;
export type SectionName = keyof SectionPrefs;
export const SECTION_NAMES = ["board", "pieces", "sound", "appearance", "notifications"] as const satisfies readonly SectionName[];

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};
/** A deep partial of the sections (what a PATCH carries for them). */
export type SectionsPatch = {
  [S in SectionName]?: DeepPartial<SectionPrefs[S]>;
};

/** Every section at its default (the store's first state without a server seed). */
export function defaultSections(): SectionPrefs {
  const { board, pieces, sound, appearance, notifications } = prefsSectionDefaults();
  return JSON.parse(JSON.stringify({ board, pieces, sound, appearance, notifications })) as SectionPrefs;
}

/** What the server render hands a store (WEB/lib/data/prefs.ts), and what a fetch or PATCH answers. */
export type PrefsSeed = {
  play: PlayPrefs;
  version: number;
  updatedAt: string | null;
  /** Phase 10's sections (absent in Phase 9 seeds: the defaults then). */
  sections?: SectionPrefs;
};

export interface PrefsState {
  userRef: string;
  base: PlayPrefs;
  pending: PlayPrefsPatch;
  play: PlayPrefs;
  sectionsBase: SectionPrefs;
  sectionsPending: SectionsPatch;
  prefs: SectionPrefs;
  version: number;
  updatedAt: string | null;
}

export type PrefsStore = StoreApi<PrefsState>;

export { PREFS_STORAGE_KEY } from "./storage-key";
import { PREFS_STORAGE_KEY } from "./storage-key";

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

/** The sections' effective document: base with the pending leaves on top. */
export function effectiveSections(base: SectionPrefs, pending: SectionsPatch): SectionPrefs {
  if (!leafPaths(pending).length) return base;
  return mergePrefs(base, pending) as unknown as SectionPrefs;
}

/** The sections' pending leaves still unconfirmed after a PATCH that carried `sent` (same leaf value → acknowledged). */
export function ackSections(pending: SectionsPatch, sent: SectionsPatch): SectionsPatch {
  let out: PrefsDoc = {};
  for (const path of leafPaths(pending)) {
    const value = getLeaf(pending, path);
    if (JSON.stringify(getLeaf(sent, path)) === JSON.stringify(value)) continue;
    out = setLeaf(out, path, value);
  }
  return out as SectionsPatch;
}

/** Leaves of `value` whose type matches the default's (shape-preserving; the server already validated values). */
function keepTyped(defaults: unknown, value: unknown): unknown {
  if (!isRecord(defaults)) return value !== undefined && typeof value === typeof defaults ? value : defaults;
  const out: PrefsDoc = {};
  for (const [k, d] of Object.entries(defaults)) out[k] = keepTyped(d, isRecord(value) ? value[k] : undefined);
  return out;
}

/** The sections of a server document, every leaf defaulted (a stored partial or malformed section reads as defaults). */
export function sectionsOfDoc(doc: unknown): SectionPrefs {
  const defaults = defaultSections();
  if (!isRecord(doc)) return defaults;
  const out: PrefsDoc = {};
  for (const name of SECTION_NAMES) out[name] = keepTyped(defaults[name], doc[name]);
  return out as unknown as SectionPrefs;
}

export function hasPending(state: Pick<PrefsState, "pending"> & Partial<Pick<PrefsState, "sectionsPending">>): boolean {
  return Object.values(state.pending).some((v) => v !== undefined) || leafPaths(state.sectionsPending ?? {}).length > 0;
}

type Persisted = {
  u: string;
  base: PlayPrefs;
  pending: PlayPrefsPatch;
  version: number;
  updatedAt: string | null;
  sections?: SectionPrefs;
  sectionsPending?: SectionsPatch;
};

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
    return {
      u: userRef,
      base: parsed.base as PlayPrefs,
      pending: parsed.pending as PlayPrefsPatch,
      version,
      updatedAt,
      ...(isRecord(parsed.sections) ? { sections: sectionsOfDoc(parsed.sections) } : {}),
      ...(isRecord(parsed.sectionsPending) ? { sectionsPending: parsed.sectionsPending as SectionsPatch } : {}),
    };
  } catch {
    return null;
  }
}

export function writePersisted(storage: PrefsStorage | null, state: PrefsState): void {
  if (!storage) return;
  try {
    const value: Persisted = {
      u: state.userRef,
      base: state.base,
      pending: state.pending,
      version: state.version,
      updatedAt: state.updatedAt,
      sections: state.sectionsBase,
      sectionsPending: state.sectionsPending,
    };
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Persistence is best effort.
  }
}

function initialState(userRef: string, seed: PrefsSeed): PrefsState {
  const sections = seed.sections ? sectionsOfDoc(seed.sections) : defaultSections();
  return {
    userRef,
    base: { ...seed.play },
    pending: {},
    play: { ...seed.play },
    sectionsBase: sections,
    sectionsPending: {},
    prefs: sections,
    version: seed.version,
    updatedAt: seed.updatedAt,
  };
}

/** A store seeded from the server render (no storage read: the first client render must match the server's HTML). */
export function createPrefsStore(userRef: string, seed: PrefsSeed): PrefsStore {
  return createStore<PrefsState>(() => initialState(userRef, seed));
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
  const sectionsBase = newer && saved.sections ? saved.sections : s.sectionsBase;
  const sectionsPending = mergePrefs(saved.sectionsPending ?? {}, s.sectionsPending) as SectionsPatch;
  store.setState({
    base,
    pending,
    play: effectivePlay(base, pending),
    sectionsBase,
    sectionsPending,
    prefs: effectiveSections(sectionsBase, sectionsPending),
    version: newer ? saved.version : s.version,
    updatedAt: newer ? saved.updatedAt : s.updatedAt,
  });
  writePersisted(storage, store.getState());
  return hasPending(store.getState());
}

/** A local change: shows at once, waits in `pending` for the debounced PATCH. `null` = back to the hub default. */
export function setPlayPref<K extends PlayKey>(
  store: PrefsStore,
  key: K,
  value: PlayPrefs[K] | null,
  storage: PrefsStorage | null = browserStorage(),
): void {
  const s = store.getState();
  const current = s.play[key];
  if (value === null ? current === undefined && s.pending[key] === undefined : current === value) return;
  const pending = { ...s.pending, [key]: value } as PlayPrefsPatch;
  store.setState({ pending, play: effectivePlay(s.base, pending) });
  writePersisted(storage, store.getState());
}

/** A Phase 10 leaf path: "board.theme", "notifications.channels.challenge.push". */
export type SectionLeafPath = `${SectionName}.${string}`;

/**
 * A local change of a Phase 10 leaf (shows at once: the board and the sound engine read the store in the same frame),
 * waiting in `sectionsPending` for the debounced PATCH. Setting the current value is a no-op.
 */
export function setSectionPref(
  store: PrefsStore,
  path: SectionLeafPath,
  value: string | number | boolean,
  storage: PrefsStorage | null = browserStorage(),
): void {
  const parts = path.split(".");
  if (!SECTION_NAMES.includes(parts[0] as SectionName) || parts.length < 2) throw new Error(`setSectionPref: unknown leaf ${path}`);
  const s = store.getState();
  if (getLeaf(s.prefs, path) === value) return;
  const sectionsPending = setLeaf(s.sectionsPending as PrefsDoc, path, value) as SectionsPatch;
  store.setState({
    sectionsPending,
    prefs: effectiveSections(s.sectionsBase, sectionsPending),
  });
  writePersisted(storage, store.getState());
}

/**
 * A server document (a PATCH answer, a refetch, a sibling tab's saved answer). Ignored when older than what the store
 * holds. `sent` / `sentSections` = the leaves of the PATCH this answers: they leave pending unless they changed again
 * meanwhile. Returns whether it was applied.
 */
export function applyServerPrefs(
  store: PrefsStore,
  seed: PrefsSeed,
  sent?: PlayPrefsPatch,
  storage: PrefsStorage | null = browserStorage(),
  sentSections?: SectionsPatch,
): boolean {
  const s = store.getState();
  if (seed.version < s.version) return false;
  const pending = sent ? ackPending(s.pending, sent) : s.pending;
  const sectionsBase = seed.sections ? sectionsOfDoc(seed.sections) : s.sectionsBase;
  const sectionsPending = sentSections ? ackSections(s.sectionsPending, sentSections) : s.sectionsPending;
  store.setState({
    base: { ...seed.play },
    pending,
    play: effectivePlay(seed.play, pending),
    sectionsBase,
    sectionsPending,
    prefs: effectiveSections(sectionsBase, sectionsPending),
    version: seed.version,
    updatedAt: seed.updatedAt,
  });
  writePersisted(storage, store.getState());
  return true;
}

/** A sibling tab's change that is not saved yet: shown here at once (its own tab sends it; the saved answer follows). */
export function applySiblingChange(store: PrefsStore, patch: PlayPrefsPatch, sections?: SectionsPatch): void {
  const s = store.getState();
  const base = effectivePlay(s.base, patch);
  const sectionsBase = sections ? effectiveSections(s.sectionsBase, sections) : s.sectionsBase;
  store.setState({
    base,
    play: effectivePlay(base, s.pending),
    sectionsBase,
    prefs: effectiveSections(sectionsBase, s.sectionsPending),
  });
}

// ── The app-wide store (one per signed-in tab; client only) ──────────────────────────────────────────────────────
let appStore: PrefsStore | null = null;
const appListeners = new Set<() => void>();

/**
 * The tab's app-wide store for `userRef` (created on first use from the seed, then the persisted entry on top).
 * Another member's store is replaced (sign-out / sign-in in one tab). Client only.
 */
export function getAppPrefsStore(userRef: string, seed: PrefsSeed, storage: PrefsStorage | null = browserStorage()): PrefsStore {
  if (typeof window === "undefined") throw new Error("getAppPrefsStore: client only");
  if (appStore && appStore.getState().userRef === userRef) return appStore;
  appStore = createPrefsStore(userRef, seed);
  restorePersisted(appStore, storage);
  for (const l of appListeners) l();
  return appStore;
}

/** The app-wide store if one is mounted (the board, sounds and theme read it outside a provider). */
export function peekAppPrefsStore(): PrefsStore | null {
  return appStore;
}

/** Signed out in this tab: drop the store (the next member gets a fresh one). */
export function dropAppPrefsStore(): void {
  appStore = null;
  for (const l of appListeners) l();
}

/** Hooks that rendered before <PrefsBootstrap> created the store re-read through this. */
export function onAppStoreChange(listener: () => void): () => void {
  appListeners.add(listener);
  return () => {
    appListeners.delete(listener);
  };
}

// ── React ────────────────────────────────────────────────────────────────────────────────────────────────────────
export const PrefsContext = createContext<PrefsStore | null>(null);
/** The server render's sections (the settings layout seeds it), used as the server snapshot by `usePrefs`. */
export const PrefsSeedContext = createContext<SectionPrefs | null>(null);

/** The provider's store (WEB/lib/prefs/PrefsProvider.tsx). Throws outside one: a hub without it is a bug. */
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

const SERVER_DEFAULTS = defaultSections();

function subscribeApp(listener: () => void): () => void {
  let unsubStore = appStore ? appStore.subscribe(listener) : null;
  const unsubAnnounce = onAppStoreChange(() => {
    unsubStore?.();
    unsubStore = appStore ? appStore.subscribe(listener) : null;
    listener();
  });
  return () => {
    unsubStore?.();
    unsubAnnounce();
  };
}

/**
 * Phase 10's sections, anywhere (Settings, the board, the game screen, the sheet): the nearest provider's store, else
 * the tab's app store, else the server seed / defaults (signed out, flag off, before <PrefsBootstrap> mounted). The
 * server snapshot is the seed (or the defaults), so a server-rendered control hydrates without a mismatch and moves to
 * the local value right after. Selectors return a leaf or an existing section object (never a new object per call).
 */
export function usePrefs<T>(selector: (prefs: SectionPrefs) => T): T {
  const provided = useContext(PrefsContext);
  const seed = useContext(PrefsSeedContext) ?? SERVER_DEFAULTS;
  return useSyncExternalStore(
    provided ? provided.subscribe : subscribeApp,
    () => selector((provided ?? appStore)?.getState().prefs ?? seed),
    () => selector(seed),
  );
}

/** Reads a section leaf outside React (event handlers, the sound engine): the app store, else the defaults. */
export function readPrefsNow(): SectionPrefs {
  return appStore?.getState().prefs ?? SERVER_DEFAULTS;
}

/** The writer Settings and the board sheet use: the nearest provider's store, else the app store (no-op without one). */
export function useSetPref(): (path: SectionLeafPath, value: string | number | boolean) => void {
  const provided = useContext(PrefsContext);
  return (path, value) => {
    const store = provided ?? appStore;
    if (store) setSectionPref(store, path, value);
  };
}
