"use client";

// The maintenance notice in the `(app)` client (phase-11 plan §5.2 S20 "scheduled banner", §5.4, §7.5; owner WP-F).
//
// - `useSystemNotice()`: the cached notice (`qk.system.notice()`), for the shell banner.
// - `useSystemNoticeSync()`: mounted once by SystemNoticeRoot. Fetches on mount, again on `visibilitychange` when the
//   copy is at least 5 minutes old, on every socket reconnect (`session:hello` after the first: a tab that missed a
//   broadcast catches up; the first connect is covered by the mount read), and writes the socket's `system:notice` straight into the cache (`null` clears it). It never opens a socket:
//   it listens on the tab's realtime connection when a page has booted one (RealtimeBoot), and re-checks on navigation.
//   With NEXT_PUBLIC_PUBLIC_V3 off the client never asks for the notice (today's network traffic exactly); the cache is
//   then filled only by a 503 `maintenance` answer and the socket event, which exist only during a real window.
// - `notifyMaintenanceRefusal()`: the shell toast for a `maintenance` socket ack (P9 queue / challenge, P12 find match).
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { notify } from "@/components/ui/toast";
import { track } from "@/lib/analytics/track";
import { qk } from "@/lib/api/keys";
import { systemNoticeQuery } from "@/lib/api/queries/system";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { getRealtime } from "@/lib/realtime/connection";
import { NOTICE_REFRESH_MIN_MS, noticeOf, refusedToastLine, type SystemNoticeV1 } from "./notice";

/** The socket event (CT/socket/system.ts `SYSTEM_EVENTS`). */
export const SYSTEM_NOTICE_EVENT = "system:notice" as const;

/** The cached notice, fetched on first use. */
export function useSystemNotice(): SystemNoticeV1 | null {
  const { data } = useQuery({ ...systemNoticeQuery(), enabled: PUBLIC_V3 });
  return data ?? null;
}

/** The payload of `system:notice` as the cache value: a valid notice, `null` (cleared), or `undefined` (ignored). */
export function noticeFromEvent(payload: unknown): SystemNoticeV1 | null | undefined {
  if (payload === null) return null;
  return noticeOf(payload) ?? undefined;
}

export function useSystemNoticeSync(): void {
  const qc = useQueryClient();
  const pathname = usePathname();
  // Mount: one fetch (deduplicated with the banner's read).
  useQuery({ ...systemNoticeQuery(), enabled: PUBLIC_V3 });

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const state = qc.getQueryState(qk.system.notice());
      if (!state || Date.now() - state.dataUpdatedAt >= NOTICE_REFRESH_MIN_MS) {
        void qc.invalidateQueries({ queryKey: qk.system.notice(), refetchType: "active" });
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [qc]);

  // The realtime connection is booted by the pages that use it, so look for it again after each navigation.
  useEffect(() => {
    const rt = getRealtime();
    if (!rt) return;
    const off = rt.on<unknown>(SYSTEM_NOTICE_EVENT, (payload) => {
      const next = noticeFromEvent(payload);
      if (next !== undefined) qc.setQueryData(qk.system.notice(), next);
    });
    // A reconnect catches up on a broadcast the tab may have missed while it was away. The tab's first connect does not:
    // the GET on mount is that read (FIX-1, verify-1 plan M1: two notice reads on every first paint).
    let helloSeen = rt.getHello() !== null;
    const offHello = rt.onHello(() => {
      if (!helloSeen) {
        helloSeen = true;
        return;
      }
      void qc.invalidateQueries({ queryKey: qk.system.notice(), refetchType: "active" });
    });
    return () => {
      off();
      offHello();
    };
  }, [qc, pathname]);
}

/** P9/P12 call sites: a `maintenance` ack → the shell toast + `maintenance_refused_action`. */
export function notifyMaintenanceRefusal(action: "queue" | "find_match" | "challenge", retryAfterMs?: number | null): void {
  const retryAt = typeof retryAfterMs === "number" && retryAfterMs > 0 ? new Date(Date.now() + retryAfterMs).toISOString() : null;
  notify.warning(refusedToastLine(retryAt), { id: "maintenance:refused" });
  track("maintenance_refused_action", { action });
}
