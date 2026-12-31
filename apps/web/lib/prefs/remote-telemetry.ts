// `prefs_synced_remote {lagMs}` (phase-10 plan §10.1 "Settings", 10 % sample; verify-1 M5): a change saved on another
// device reached this tab. The app-wide sync (<PrefsRoot>) hands the realtime handler this wrapper instead of the bare
// sync: when a `prefs:updated` made the tab refetch, the lag from the server document's `updatedAt` to now is
// reported for one event in ten. Pure (the sampler, clock and sink are injected) so the unit test can pin it.
import type { PrefsEventTarget } from "@/lib/realtime/handlers/prefs";

export const PREFS_REMOTE_SAMPLE = 0.1;
const LAG_CAP_MS = 3_600_000;

export function remoteSyncTarget(
  sync: PrefsEventTarget,
  opts: {
    /** The `updatedAt` of the last server document the store took (ISO), or null. */
    lastServerAt: () => string | null;
    track: (lagMs: number) => void;
    now?: () => number;
    random?: () => number;
  },
): PrefsEventTarget {
  const now = opts.now ?? Date.now;
  const random = opts.random ?? Math.random;
  return {
    async onRemoteVersion(version) {
      const refetched = await sync.onRemoteVersion(version);
      const at = opts.lastServerAt();
      if (refetched && at && random() < PREFS_REMOTE_SAMPLE) {
        const lag = now() - Date.parse(at);
        if (Number.isFinite(lag)) opts.track(Math.min(Math.max(0, Math.round(lag)), LAG_CAP_MS));
      }
      return refetched;
    },
    onResync: () => sync.onResync(),
  };
}
