// User-room event → profile caches (phase-10 plan §5.4 `profile:updated`):
//
//   profile:updated {fields}  the member's profile changed in another tab or device (ME-6b, ME-7, P5 W8's zone):
//                             `qk.me()` (shell avatar and name), `qk.profile.mine()` (the edit form) and the own public
//                             body `qk.players.public(self)` go stale; mounted pages refetch, others refetch on next use.
//   hello (resync)            after a reconnect with a gap, the same keys go stale once.
//
// Mounted by the profile page and the profile edit page (`useProfileEvents`); it takes the "user" hold while mounted.
import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { qk } from "@/lib/api/keys";
import { getRealtime, type RealtimeConnection } from "../connection";

export const PROFILE_EVENT = "profile:updated";

type Frame = { v?: unknown; fields?: unknown; useq?: unknown };

/** The field list of a `profile:updated` frame, or null for a malformed frame (ignored). */
export function profileUpdatedFields(frame: unknown): string[] | null {
  if (!frame || typeof frame !== "object") return null;
  const f = frame as Frame;
  if (f.v !== 1 || !Array.isArray(f.fields) || f.fields.length === 0) return null;
  return f.fields.every((x) => typeof x === "string") ? (f.fields as string[]) : null;
}

/** The keys a profile change marks stale (`self` = the member's own username, when known). */
export function staleProfileKeys(self: string | null): readonly (readonly unknown[])[] {
  return [qk.me(), qk.profile.mine(), ...(self ? [qk.players.public(self)] : []), qk.mine.all()];
}

type Realtime = Pick<RealtimeConnection, "acquire" | "on" | "noteUseq" | "onHello">;

export function subscribeProfileEvents(rt: Realtime, qc: Pick<QueryClient, "invalidateQueries">, self: string | null): () => void {
  const release = rt.acquire("user");
  const stale = () => {
    for (const key of staleProfileKeys(self)) void qc.invalidateQueries({ queryKey: key });
  };
  const off = rt.on<Frame>(PROFILE_EVENT, (frame) => {
    if (frame && typeof frame === "object" && typeof frame.useq === "number") rt.noteUseq(frame.useq);
    if (profileUpdatedFields(frame)) stale();
  });
  const offHello = rt.onHello((_hello, resync) => {
    if (resync) stale();
  });
  return () => {
    off();
    offHello();
    release();
  };
}

/** Keeps the profile caches in step with the member's other tabs and devices while mounted. */
export function useProfileEvents(self: string | null, enabled = true): void {
  const qc = useQueryClient();
  useEffect(() => {
    const rt = getRealtime();
    if (!enabled || !rt) return;
    return subscribeProfileEvents(rt, qc, self);
  }, [qc, self, enabled]);
}
