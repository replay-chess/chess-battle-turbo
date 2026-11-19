"use client";
// Preferences sync (phase-09 plan §5.4 prefs row; client-data-layer §6.3; api-perf AP-24). The engine behind
// <PrefsProvider> (./PrefsProvider.tsx), free of React so it is tested directly:
//
//   local change   the store's `pending` gains a leaf → sibling tabs hear `{t:"change"}` at once and show it; a PATCH
//                  of every pending leaf goes 500 ms after the last change (PREFS_PATCH_DEBOUNCE_MS), through the
//                  mutation scope `prefs` (one at a time, in order); `pagehide` / a hidden tab sends at once.
//   PATCH answer   the store takes the server document and version (the sent leaves leave `pending` unless they
//                  changed again in flight); sibling tabs hear `{t:"saved", play, version}` and take it too.
//   failure        the local value stays and nothing is shown (prefs are a convenience); the leaves stay pending and
//                  go with the next change or the next load (they are persisted).
//   prefs:updated  another device saved: refetch ONLY when this tab's version is lower (shouldRefetchPrefs), so the
//                  device that saved, and its sibling tabs told over BroadcastChannel first, never refetch. While a
//                  PATCH of this tab is in flight the check waits for its answer (the event may be its own echo).
//   resync         after a reconnect gap (P2's hello rule) one refetch, since an event may have been missed.
import type { PlayPrefs, PlayPrefsPatch, PrefsData, PrefsPatchInput } from "@repo/contracts/http/preferences";
import { PREFS_BROADCAST_CHANNEL, PREFS_PATCH_DEBOUNCE_MS } from "@repo/contracts/http/play-paths";
import { shouldRefetchPrefs } from "@/features/play/api/prefs";
import { applyServerPrefs, applySiblingChange, hasPending, type PrefsSeed, type PrefsState, type PrefsStorage, type PrefsStore } from "./store";

/** Sibling-tab messages on BroadcastChannel('rc-prefs'). `u` = the member's ref (another member's tab ignores them). */
export type PrefsMessage =
  | { t: "change"; from: string; u: string; patch: PlayPrefsPatch }
  | { t: "saved"; from: string; u: string; play: PlayPrefs; version: number; updatedAt: string | null };

export interface PrefsChannel {
  postMessage(message: PrefsMessage): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface PrefsSyncDeps {
  /** ME-3b (the `prefs`-scoped mutation in the app). */
  send(body: PrefsPatchInput): Promise<PrefsData>;
  /** ME-3a, bypassing staleness (the ETag makes an unchanged answer a 304). */
  fetch(): Promise<PrefsData>;
  /** BroadcastChannel('rc-prefs'), or null where it does not exist. */
  channel?: () => PrefsChannel | null;
  tabId?: string;
  debounceMs?: number;
  timers?: Timers;
  storage?: PrefsStorage | null;
  /** Called with every server document the store took (the app writes `qk.prefs()`). */
  onServer?(data: PrefsData): void;
}

export interface PrefsSync {
  /** Sends the pending leaves now (pagehide, hidden tab, tests). Resolves when the PATCH (if any) settled. */
  flushNow(): Promise<void>;
  /** A `prefs:updated {version}` from the server. Resolves with whether it refetched. */
  onRemoteVersion(version: number): Promise<boolean>;
  /** A reconnect after a gap: one refetch. */
  onResync(): Promise<void>;
  /** PATCHes sent and refetches made (telemetry and tests). */
  readonly stats: { patches: number; refetches: number };
  dispose(): void;
}

/** How long a `prefs:updated` waits for a sibling tab's "saved" message before refetching (tabs with a channel). */
export const SIBLING_SAVED_GRACE_MS = 300;

const defaultTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function newTabId(): string {
  try {
    return globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  } catch {
    return Math.random().toString(36).slice(2);
  }
}

/** BroadcastChannel('rc-prefs'), or null (old browsers, SSR, a throwing constructor). */
export function browserPrefsChannel(): PrefsChannel | null {
  try {
    if (typeof BroadcastChannel === "undefined") return null;
    return new BroadcastChannel(PREFS_BROADCAST_CHANNEL) as unknown as PrefsChannel;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A sibling's message for this member, validated; null for our own, another member's or a malformed one. */
export function parsePrefsMessage(data: unknown, selfId: string, userRef: string): PrefsMessage | null {
  if (!isRecord(data) || typeof data.from !== "string" || data.from === selfId || data.u !== userRef) return null;
  if (data.t === "change" && isRecord(data.patch)) return data as PrefsMessage;
  if (
    data.t === "saved" &&
    isRecord(data.play) &&
    typeof data.version === "number" &&
    Number.isInteger(data.version) &&
    data.version >= 0 &&
    (data.updatedAt === null || typeof data.updatedAt === "string")
  ) {
    return data as PrefsMessage;
  }
  return null;
}

/** The leaves whose pending value changed from `prev` to `next` (a local change), or null when none did. */
export function changedLeaves(prev: PlayPrefsPatch, next: PlayPrefsPatch): PlayPrefsPatch | null {
  if (prev === next) return null;
  const out: Record<string, unknown> = {};
  let any = false;
  for (const [leaf, value] of Object.entries(next)) {
    if (value === undefined || prev[leaf as keyof PlayPrefsPatch] === value) continue;
    out[leaf] = value;
    any = true;
  }
  return any ? (out as PlayPrefsPatch) : null;
}

export function seedOf(data: PrefsData): PrefsSeed {
  return { play: data.prefs.play, version: data.version, updatedAt: data.updatedAt };
}

export function createPrefsSync(store: PrefsStore, deps: PrefsSyncDeps): PrefsSync {
  const timers = deps.timers ?? defaultTimers;
  const debounceMs = deps.debounceMs ?? PREFS_PATCH_DEBOUNCE_MS;
  const tabId = deps.tabId ?? newTabId();
  const storage = deps.storage === undefined ? null : deps.storage;
  const userRef = store.getState().userRef;
  const stats = { patches: 0, refetches: 0 };
  let channel: PrefsChannel | null = null;
  try {
    channel = deps.channel?.() ?? null;
  } catch {
    channel = null;
  }
  let timer: unknown = null;
  let inFlight: Promise<void> | null = null;
  let remoteWhileInFlight = -1;
  let disposed = false;

  const post = (message: PrefsMessage) => {
    try {
      channel?.postMessage(message);
    } catch {
      // Sibling sync is best effort.
    }
  };

  const take = (data: PrefsData, sent?: PlayPrefsPatch): boolean => {
    const applied = applyServerPrefs(store, seedOf(data), sent, storage);
    if (applied) deps.onServer?.(data);
    return applied;
  };

  const refetch = async (): Promise<void> => {
    stats.refetches += 1;
    try {
      take(await deps.fetch());
    } catch {
      // The next load or event catches up.
    }
  };

  const schedule = () => {
    if (disposed) return;
    if (timer !== null) timers.clear(timer);
    timer = timers.set(() => {
      timer = null;
      void flush();
    }, debounceMs);
  };

  async function flush(): Promise<void> {
    if (disposed) return;
    if (inFlight) {
      // Changes made while a PATCH is in flight go in the next one, after this one answers (scope order).
      await inFlight;
      if (hasPending(store.getState())) return flush();
      return;
    }
    const state: PrefsState = store.getState();
    if (!hasPending(state)) return;
    const sent: PlayPrefsPatch = { ...state.pending };
    stats.patches += 1;
    inFlight = (async () => {
      try {
        const data = await deps.send({ patch: { play: sent }, baseVersion: state.version });
        if (take(data, sent)) post({ t: "saved", from: tabId, u: userRef, play: data.prefs.play, version: data.version, updatedAt: data.updatedAt });
      } catch {
        // Failure keeps the local value and shows nothing; the leaves stay pending (and persisted).
      }
    })();
    try {
      await inFlight;
    } finally {
      inFlight = null;
    }
    if (remoteWhileInFlight >= 0) {
      const v = remoteWhileInFlight;
      remoteWhileInFlight = -1;
      if (shouldRefetchPrefs(store.getState().version, v)) await refetch();
    }
  }

  const unsubscribe = store.subscribe((next, prev) => {
    const changed = changedLeaves(prev.pending, next.pending);
    if (!changed) return;
    post({ t: "change", from: tabId, u: userRef, patch: changed });
    schedule();
  });

  if (channel) {
    channel.onmessage = (event) => {
      const message = parsePrefsMessage(event.data, tabId, userRef);
      if (!message) return;
      if (message.t === "change") applySiblingChange(store, message.patch);
      // The sibling already wrote its answer to its own query cache; here only the store takes it.
      else applyServerPrefs(store, { play: message.play, version: message.version, updatedAt: message.updatedAt }, undefined, storage);
    };
  }

  if (hasPending(store.getState())) schedule();

  return {
    async flushNow() {
      if (timer !== null) {
        timers.clear(timer);
        timer = null;
      }
      await flush();
    },
    async onRemoteVersion(version: number) {
      if (inFlight) {
        remoteWhileInFlight = Math.max(remoteWhileInFlight, version);
        return false;
      }
      if (!shouldRefetchPrefs(store.getState().version, version)) return false;
      // A sibling tab's "saved" (BroadcastChannel) and the server's `prefs:updated` race: the event can land first, and
      // the tab then refetched what the channel was about to hand it (play-hub.spec, FIX-1: one GET in the sibling).
      // With a channel, give the sibling's message SIBLING_SAVED_GRACE_MS before deciding.
      if (channel) {
        await new Promise<void>((resolve) => timers.set(resolve, SIBLING_SAVED_GRACE_MS));
        if (disposed || !shouldRefetchPrefs(store.getState().version, version)) return false;
      }
      await refetch();
      return true;
    },
    async onResync() {
      await refetch();
    },
    stats,
    dispose() {
      disposed = true;
      if (timer !== null) timers.clear(timer);
      timer = null;
      unsubscribe();
      if (channel) {
        channel.onmessage = null;
        try {
          channel.close();
        } catch {
          // Already closed.
        }
      }
    },
  };
}
