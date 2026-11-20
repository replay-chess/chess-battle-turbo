"use client";

// AppSwBoot (phase-11 plan §5.1 "SW user" and "Online state", §7.6, S19; owner WP-E): the `(app)` layout's
// service-worker island on NEXT_PUBLIC_PWA_V3 builds (app/_p11/app-pwa.pwa-on.tsx). Renders nothing. On every boot:
//   - posts the viewer's ref to the worker (`SET_USER`, lib/pwa/sw-user.ts), so the per-user page cache
//     `rc-pages:u:<ref>` holds this member's pages only (a signed-out render posts null);
//   - writes the offline snapshots the static /offline page reads (lib/offline/idb.ts): `current` (this device's
//     member) and `u:<ref>:shell` (initials and name for its frame), from the viewer the layout seeded (qk.me);
//   - feeds TanStack's onlineManager from lib/offline/useOnline.ts (queries pause offline; mutations resume and
//     active stale queries refetch when the probe says the app is back: no hard reload), and asks for a probe when a
//     query fails with a network error while the browser says online (captive portal);
//   - registers the Background Sync tag `rc-outbox` when the tab goes offline, and flushes the training outbox when
//     the worker says so (worker/sync.ts `FLUSH_OUTBOX`);
//   - reports `offline_back_online` with the offline duration bucket;
//   - reports `pwa_launch` once per tab when the app was opened from the installed icon (the manifest's
//     start_url `/home?source=pwa`).
import { useEffect } from "react";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { useCachedMe } from "@/lib/api/queries/cached-me";
import { hasSignOutIntent } from "@/components/system/session-guard";
import { initialsOf, writeCurrentUser, writeSnapshot } from "@/lib/offline/idb";
import { isOnlineStatus } from "@/lib/offline/onlineReducer";
import { offlineBucket, trackOffline } from "@/lib/offline/telemetry";
import { onlineStore } from "@/lib/offline/useOnline";
import { postSwUser } from "@/lib/pwa/sw-user";

const OUTBOX_SYNC_TAG = "rc-outbox";
const PWA_LAUNCH_KEY = "rc.pwa.launched";

async function flushOutbox(userRef: string): Promise<void> {
  const [sync, outbox] = await Promise.all([import("@/lib/offline/attempts-sync"), import("@/lib/offline/outbox")]);
  if ((await outbox.pendingAttempts(userRef)).length) await sync.getAttemptsScheduler(userRef).flush();
}

function isNetworkError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: unknown; code?: unknown; name?: unknown };
  return (e.status === 0 && (e.code === "network" || e.code === "timeout")) || e.name === "TypeError";
}

type SyncRegistration = ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } };

export function AppSwBoot({ userRef }: { userRef: string | null }) {
  const qc = useQueryClient();
  // The seeded viewer only (lib/api/queries/cached-me.ts): a signed-out visitor of a public (app) page asks for nothing.
  const name = useCachedMe()?.user.name ?? null;

  // Who the worker caches for, and whose offline snapshots these are.
  useEffect(() => {
    postSwUser(userRef);
    if (userRef) void writeCurrentUser(userRef);
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    // A worker that takes control later (the first install, an update) hears it too.
    const onController = () => postSwUser(userRef);
    navigator.serviceWorker.addEventListener("controllerchange", onController);
    return () => navigator.serviceWorker.removeEventListener("controllerchange", onController);
  }, [userRef]);

  useEffect(() => {
    // Never after a sign-out started on this tab: its clear of rc-offline must be the last word (FIX-1).
    if (!userRef || !name || hasSignOutIntent()) return;
    void writeSnapshot(userRef, "shell", { v: 1, savedAt: Date.now(), initials: initialsOf(name), name: name.slice(0, 120) });
  }, [userRef, name]);

  // The connection state drives TanStack Query; network failures ask for a probe.
  useEffect(() => {
    const store = onlineStore();
    onlineManager.setEventListener((setOnline) => {
      const apply = () => setOnline(isOnlineStatus(store.getState().status));
      apply();
      return store.subscribe(apply);
    });
    const stopQueries = qc.getQueryCache().subscribe((e) => {
      if (e.type === "updated" && e.action.type === "error" && isNetworkError(e.action.error)) store.reportNetworkError();
    });
    let offlineSince = store.getState().offlineSince;
    const stopWatch = store.subscribe(() => {
      const s = store.getState();
      if (s.status === "back_online" && offlineSince !== null) {
        trackOffline("offline_back_online", { offline_ms_bucket: offlineBucket(Date.now() - offlineSince) });
      }
      offlineSince = s.offlineSince;
      if (s.status === "offline" && userRef && "serviceWorker" in navigator) {
        void navigator.serviceWorker.ready
          .then((reg) => (reg as SyncRegistration).sync?.register(OUTBOX_SYNC_TAG))
          .catch(() => undefined);
      }
    });
    return () => {
      stopQueries();
      stopWatch();
    };
  }, [qc, userRef]);

  // A launch from the installed app (manifest start_url `/home?source=pwa`): once per tab, not on every soft navigation.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("source") !== "pwa") return;
    try {
      if (sessionStorage.getItem(PWA_LAUNCH_KEY)) return;
      sessionStorage.setItem(PWA_LAUNCH_KEY, "1");
    } catch {
      // Storage blocked: report this boot anyway.
    }
    trackOffline("pwa_launch", { source: "pwa" });
  }, []);

  // Background Sync: the worker asks the page to send what waits.
  useEffect(() => {
    if (!userRef || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      if ((e.data as { type?: unknown } | null)?.type === "FLUSH_OUTBOX") void flushOutbox(userRef).catch(() => undefined);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [userRef]);

  return null;
}
