// User-room event → synced preferences (phase-09 plan §5.4 prefs row, §7.3; api-perf AP-24; owner WP-H):
//
//   prefs:updated {version}  another device saved its preferences: the tab refetches ME-3a only when its own version
//                            is lower (WEB/lib/prefs/sync.ts `onRemoteVersion`). The device that saved already holds
//                            that version from its PATCH answer, and its sibling tabs got it over BroadcastChannel
//                            first, so neither refetches.
//   hello (resync)           after a reconnect with a gap (P2's resync rule: `bootId` changed or a `useq` gap) one
//                            refetch, since an event may have been missed (an unchanged answer is a 304).
//
// Mounted by <PrefsProvider> (WEB/lib/prefs/PrefsProvider.tsx), which only the v3 hub renders (`play-hub-v3`); it takes
// the "user" hold while mounted.
import { useEffect } from "react";
import { getRealtime, type RealtimeConnection } from "../connection";
import { loadFrameValidator } from "../validate.dev";

export const PREFS_EVENT = "prefs:updated";

/** What the handler drives (a PrefsSync from WEB/lib/prefs/sync.ts). */
export interface PrefsEventTarget {
  onRemoteVersion(version: number): Promise<boolean>;
  onResync(): Promise<void>;
}

type Frame = { v?: unknown; version?: unknown; useq?: unknown };

/** The version a `prefs:updated` frame carries, or null for a malformed frame (ignored). */
export function prefsUpdatedVersion(frame: unknown): number | null {
  if (!frame || typeof frame !== "object") return null;
  const f = frame as Frame;
  if (f.v !== 1 || typeof f.version !== "number" || !Number.isInteger(f.version) || f.version < 0) return null;
  return f.version;
}

function validateDev(payload: unknown): void {
  if (process.env.NODE_ENV === "production") return;
  void loadFrameValidator().then((validate) => validate?.(PREFS_EVENT, payload));
}

type Realtime = Pick<RealtimeConnection, "acquire" | "on" | "noteUseq" | "onHello">;

/** Subscribes the target to the user room's prefs events; returns the stop function (releases the hold). */
export function subscribePrefsEvents(rt: Realtime, target: PrefsEventTarget): () => void {
  const release = rt.acquire("user");
  const off = rt.on<Frame>(PREFS_EVENT, (frame) => {
    if (frame && typeof frame === "object" && typeof frame.useq === "number") rt.noteUseq(frame.useq);
    validateDev(frame);
    const version = prefsUpdatedVersion(frame);
    if (version !== null) void target.onRemoteVersion(version);
  });
  const offHello = rt.onHello((_hello, resync) => {
    if (resync) void target.onResync();
  });
  return () => {
    off();
    offHello();
    release();
  };
}

/** Hook form: subscribes while mounted and `target` is set (no-op without a realtime connection). */
export function usePrefsEvents(target: PrefsEventTarget | null): void {
  useEffect(() => {
    const rt = getRealtime();
    if (!rt || !target) return;
    return subscribePrefsEvents(rt, target);
  }, [target]);
}
