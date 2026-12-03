"use client";
// The Settings save indicator (phase-10 plan §4.5 "Save indicator"): `role=status`, "SAVED · SYNCED" for 2.6 s after
// a successful PATCH; "SAVED ON THIS DEVICE · Couldn't sync" with [Retry] after the last retry failed. One
// announcement per flush (the status changes once per PATCH, never per keystroke). Prefs sections read the app-wide
// sync status (lib/prefs/PrefsRoot.tsx); Settings › Training passes its own mutation state.
import { createContext, useContext, useEffect, useState } from "react";
import { Check, CloudOff } from "lucide-react";
import { PREFS_SAVED_PILL_MS } from "@repo/contracts/http/preferences.plain";
import { retryPrefsSync, usePrefsSyncStatus } from "@/lib/prefs/PrefsRoot";
import type { PrefsSyncStatus } from "@/lib/prefs/sync";

export type PillState = "idle" | "saved" | "failed";

/** What the pill shows for a sync status at `now`. */
export function pillState(status: PrefsSyncStatus, now: number): PillState {
  if (status.state === "failed") return "failed";
  if (status.state === "saved" && now - status.at < PREFS_SAVED_PILL_MS) return "saved";
  return "idle";
}

export function SavePillView({ state, onRetry }: { state: PillState; onRetry?: () => void }) {
  return (
    <span role="status" className="inline-flex min-h-6 items-center gap-2" data-testid="settings-save-pill" data-state={state}>
      {state === "saved" ? (
        <span className="inline-flex animate-rc-fade items-center gap-1.5 font-mono text-label tracking-label text-cb-good motion-reduce:animate-none">
          <Check aria-hidden="true" className="size-3.5" />
          SAVED · SYNCED
        </span>
      ) : state === "failed" ? (
        <>
          <span className="inline-flex items-center gap-1.5 font-mono text-label tracking-label text-cb-warn">
            <CloudOff aria-hidden="true" className="size-3.5" />
            SAVED ON THIS DEVICE · Couldn&apos;t sync
          </span>
          {onRetry ? (
            <button type="button" onClick={onRetry} className="min-h-11 px-1 text-ui underline underline-offset-3" data-testid="settings-sync-retry">
              Retry
            </button>
          ) : null}
        </>
      ) : null}
    </span>
  );
}

/** Demo routes force the pill's state (`/dev/ui/account/settings?state=saved|sync_failed`). */
export const ForcedPillContext = createContext<PillState | null>(null);

/** The pill for the synced sections (board, pieces, sounds, appearance, notifications). */
export function SavePill() {
  const forced = useContext(ForcedPillContext);
  const status = usePrefsSyncStatus();
  const [now, setNow] = useState(0);
  const savedAt = status.state === "saved" ? status.at : null;
  useEffect(() => {
    if (savedAt === null) return;
    setNow(Date.now());
    const t = setTimeout(() => setNow(Date.now()), Math.max(0, savedAt + PREFS_SAVED_PILL_MS - Date.now()) + 20);
    return () => clearTimeout(t);
  }, [savedAt]);
  return <SavePillView state={forced ?? pillState(status, now || (savedAt ?? 0))} onRetry={retryPrefsSync} />;
}
