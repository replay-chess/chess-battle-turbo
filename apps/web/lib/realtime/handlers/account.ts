// User-room event → the Account page's export status (phase-10 plan §5.4 `export:ready`, §5.2 "Settings › Account"):
//
//   export:ready {v:1, jobRef, expiresAt}   EXPORT_BUILD finished the archive (emitted by the worker, kid `wk`, one
//                                           frame per export, deduped by `export:ready:<jobRef>`): the cached status
//                                           (`qk.account.exportStatus()`) becomes `ready` at once, no request.
//   hello (resync)                          after a reconnect with a gap the status goes stale once (a missed frame
//                                           shows on the next read).
//
// Mounted by the Account page (`useAccountEvents`) while it is open; it takes the "user" hold while mounted.
import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ExportStatusDTO } from "@repo/contracts/http/account";
import { qk } from "@/lib/api/keys";
import { readyStatus } from "@/features/account/model";
import { getRealtime, type RealtimeConnection } from "../connection";

export const EXPORT_READY_EVENT = "export:ready";

type Frame = { v?: unknown; jobRef?: unknown; expiresAt?: unknown; useq?: unknown };

/** The frame's payload, or null for a malformed frame (ignored). */
export function exportReadyOf(frame: unknown): { jobRef: string; expiresAt: string } | null {
  if (!frame || typeof frame !== "object") return null;
  const f = frame as Frame;
  if (f.v !== 1 || typeof f.jobRef !== "string" || !f.jobRef || typeof f.expiresAt !== "string") return null;
  if (Number.isNaN(new Date(f.expiresAt).getTime())) return null;
  return { jobRef: f.jobRef, expiresAt: f.expiresAt };
}

type Realtime = Pick<RealtimeConnection, "acquire" | "on" | "noteUseq" | "onHello">;
type Cache = Pick<QueryClient, "getQueryData" | "setQueryData" | "invalidateQueries">;

export function subscribeAccountEvents(rt: Realtime, qc: Cache, now: () => Date = () => new Date()): () => void {
  const release = rt.acquire("user");
  const key = qk.account.exportStatus();
  const off = rt.on<Frame>(EXPORT_READY_EVENT, (frame) => {
    if (frame && typeof frame === "object" && typeof frame.useq === "number") rt.noteUseq(frame.useq);
    const ready = exportReadyOf(frame);
    if (!ready) return;
    const next = readyStatus(qc.getQueryData<ExportStatusDTO>(key), ready, now());
    if (next) qc.setQueryData(key, next);
    else void qc.invalidateQueries({ queryKey: key });
  });
  const offHello = rt.onHello((_hello, resync) => {
    if (resync) void qc.invalidateQueries({ queryKey: key });
  });
  return () => {
    off();
    offHello();
    release();
  };
}

/** Keeps the export status live while the Account page is mounted. */
export function useAccountEvents(enabled = true): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const rt = getRealtime();
    if (!rt) return;
    return subscribeAccountEvents(rt, qc);
  }, [qc, enabled]);
}
