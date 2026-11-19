// `prefs:updated {version}` to the member's own user room after ME-3b (phase-09 plan §5.4 prefs row, §7.3; api-perf
// AP-24): P2's `POST /internal/emit` body `{v:1, targets:[{userRef}], event, data, dedupeKey}`, signed by internalFetch()
// with kid `web`. The payload is validated against CT/socket/user.ts first. Runs inside `after()` and never throws: a
// lost emit only means another device shows the old value until its next load (prefs are a convenience).
//
// Receivers (WEB/lib/realtime/handlers/prefs.ts) refetch only when their version is lower, so the device that made the
// PATCH (and its sibling tabs, told over BroadcastChannel first) never refetch. The dedupe key is per user and version:
// the same version is one event even if the after() task ran twice.
import { PrefsUpdatedEvent } from "@repo/contracts/socket/user";
import { getRouteDeps } from "@/lib/api/context";
import { InternalFetchConfigError, internalFetch } from "@/lib/internal/fetch";

let fetchImpl: typeof fetch | undefined;

/** Test seam: the transport internalFetch uses for this emit; returns a restore function. */
export function setPrefsEmitTransport(next: typeof fetch | undefined): () => void {
  const previous = fetchImpl;
  fetchImpl = next;
  return () => {
    fetchImpl = previous;
  };
}

/** The emit's dedupe key (one event per user and version). */
export function prefsEmitDedupeKey(userRef: string, version: number): string {
  return `prefs:${userRef}:${version}`;
}

/** The `/internal/emit` body for one version. */
export function prefsEmitBody(userRef: string, version: number) {
  return {
    v: 1 as const,
    targets: [{ userRef }],
    event: "prefs:updated" as const,
    data: { v: 1 as const, version },
    dedupeKey: prefsEmitDedupeKey(userRef, version),
  };
}

export async function emitPrefsUpdated(userRef: string, version: number): Promise<boolean> {
  const deps = getRouteDeps();
  if (!userRef) return false;
  const payload = PrefsUpdatedEvent.safeParse({ v: 1, version });
  if (!payload.success) {
    deps.log("warn", "prefs.emit_invalid", { event: "prefs:updated" });
    return false;
  }
  try {
    const res = await internalFetch("/internal/emit", {
      body: prefsEmitBody(userRef, payload.data.version),
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    await res.arrayBuffer().catch(() => undefined);
    if (!res.ok) deps.log("warn", "prefs.emit_refused", { event: "prefs:updated", status: res.status });
    return res.ok;
  } catch (err) {
    deps.log("warn", "prefs.emit_failed", {
      event: "prefs:updated",
      reason: err instanceof InternalFetchConfigError ? err.message : err instanceof Error ? err.name : "unknown",
    });
    return false;
  }
}
