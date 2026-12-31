// User-room event → block state (phase-10 plan §5.4 `blocks:changed`):
//
//   blocks:changed {username, blocked}  the member blocked or unblocked a player in another tab or device (ME-12a/b
//                                       send it to the BLOCKER's own room only): `qk.players.viewer(username).blocked`
//                                       is patched in place (the menu flips Block ↔ Unblock, Challenge hides or shows)
//                                       and the query goes stale so canChallenge and the presence ticket follow.
//
// Mounted by the profile page (`useBlocksEvents`); it takes the "user" hold while mounted.
import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { PlayerViewer } from "@repo/contracts/http/players";
import { qk } from "@/lib/api/keys";
import { getRealtime, type RealtimeConnection } from "../connection";

export const BLOCKS_EVENT = "blocks:changed";

type Frame = { v?: unknown; username?: unknown; blocked?: unknown; useq?: unknown };

/** `{username, blocked}` of a frame, or null for a malformed one (ignored). */
export function blocksChangedOf(frame: unknown): { username: string; blocked: boolean } | null {
  if (!frame || typeof frame !== "object") return null;
  const f = frame as Frame;
  if (f.v !== 1 || typeof f.username !== "string" || f.username.length === 0 || typeof f.blocked !== "boolean") return null;
  return { username: f.username, blocked: f.blocked };
}

type Realtime = Pick<RealtimeConnection, "acquire" | "on" | "noteUseq">;
type Cache = Pick<QueryClient, "setQueryData" | "invalidateQueries">;

/** Applies one change to the cache (exported for the unit test). */
export function applyBlocksChanged(qc: Cache, change: { username: string; blocked: boolean }): void {
  const key = qk.players.viewer(change.username);
  qc.setQueryData<PlayerViewer>(key, (prev) =>
    prev ? { ...prev, blocked: change.blocked, canChallenge: change.blocked ? false : prev.canChallenge } : prev,
  );
  void qc.invalidateQueries({ queryKey: key });
}

export function subscribeBlocksEvents(rt: Realtime, qc: Cache): () => void {
  const release = rt.acquire("user");
  const off = rt.on<Frame>(BLOCKS_EVENT, (frame) => {
    if (frame && typeof frame === "object" && typeof frame.useq === "number") rt.noteUseq(frame.useq);
    const change = blocksChangedOf(frame);
    if (change) applyBlocksChanged(qc, change);
  });
  return () => {
    off();
    release();
  };
}

export function useBlocksEvents(enabled = true): void {
  const qc = useQueryClient();
  useEffect(() => {
    const rt = getRealtime();
    if (!enabled || !rt) return;
    return subscribeBlocksEvents(rt, qc);
  }, [qc, enabled]);
}
