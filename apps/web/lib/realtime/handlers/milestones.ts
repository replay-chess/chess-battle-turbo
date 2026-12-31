// User-room event → milestone toast and caches (phase-10 plan §5.4 `milestone:awarded`, §8.9):
//
//   milestone:awarded {kind, key, title, detail}  MILESTONES_EVALUATE awarded a milestone (emitted by the worker, kid
//                                                 `wk`, one frame per award, deduped by `milestone:<ref>:<kind>:<key>`):
//                                                 an achievement toast ("New blitz high: 1520") and the own Milestones tab
//                                                 (`qk.mine.milestones()`) plus the own public body go stale.
//   hello (resync)                                after a reconnect with a gap, the same keys go stale once (no toast:
//                                                 a missed award shows in the tab).
//
// Mounted once per signed-in tab by <AccountUserEvents> (lib/prefs/AccountUserEvents.tsx, rendered by <PrefsBootstrap>
// in the (app) layout while `account-v3` is on), through `attachAppMilestoneEvents`: PASSIVE, it takes no hold, so it
// never opens the socket (a bot game opens none, P2) and hears awards while any feature holds the connection (Home,
// Train, a review, a live game: where awards happen). It re-attaches when the socket is booted later
// (`onRealtimeBooted`). Without the member's username the public milestone lists of every cached player go stale
// (awards are rare; only mounted queries refetch).
import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { qk } from "@/lib/api/keys";
import { getRealtime, type RealtimeConnection } from "../connection";

export const MILESTONE_EVENT = "milestone:awarded";

type Frame = { v?: unknown; kind?: unknown; key?: unknown; title?: unknown; detail?: unknown; useq?: unknown };

export interface MilestoneAward {
  kind: string;
  key: string;
  title: string;
  detail: string | null;
}

/** The award a frame carries, or null for a malformed frame (ignored). */
export function milestoneAwardOf(frame: unknown): MilestoneAward | null {
  if (!frame || typeof frame !== "object") return null;
  const f = frame as Frame;
  if (f.v !== 1 || typeof f.kind !== "string" || typeof f.key !== "string" || typeof f.title !== "string" || f.title.length === 0) return null;
  return { kind: f.kind, key: f.key, title: f.title.slice(0, 80), detail: typeof f.detail === "string" ? f.detail.slice(0, 120) : null };
}

/** The keys an award marks stale (`self` = the member's own username, when known). */
export function staleMilestoneKeys(self: string | null): readonly (readonly unknown[])[] {
  return [qk.mine.milestones(), ...(self ? [qk.players.milestones(self), qk.players.public(self)] : [])];
}

/** The toast's id: one toast per award even if a frame arrives twice. */
export function milestoneToastId(a: MilestoneAward): string {
  return `milestone:${a.kind}:${a.key}`;
}

type Realtime = Pick<RealtimeConnection, "acquire" | "on" | "noteUseq" | "onHello">;
type Toast = (award: MilestoneAward) => void;

export function subscribeMilestoneEvents(
  rt: Realtime,
  qc: Pick<QueryClient, "invalidateQueries">,
  self: string | null,
  toast: Toast,
  opts: { hold?: boolean } = {},
): () => void {
  const release = opts.hold === false ? () => {} : rt.acquire("user");
  const stale = () => {
    for (const key of staleMilestoneKeys(self)) void qc.invalidateQueries({ queryKey: key });
    if (!self) void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === "players" && q.queryKey[2] === "milestones" });
  };
  const off = rt.on<Frame>(MILESTONE_EVENT, (frame) => {
    if (frame && typeof frame === "object" && typeof frame.useq === "number") rt.noteUseq(frame.useq);
    const award = milestoneAwardOf(frame);
    if (!award) return;
    toast(award);
    stale();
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

/** The achievement toast (the UI kit's `notify.achievement`, loaded only when an award arrives). */
async function showAward(award: MilestoneAward): Promise<void> {
  const { notify } = await import("@/components/ui/toast");
  notify.achievement(award.title, { id: milestoneToastId(award) });
}

/** Toasts awards and keeps the milestone caches fresh while mounted. */
export function useMilestoneEvents(self: string | null, enabled = true): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const rt = getRealtime();
    if (!rt) return;
    return subscribeMilestoneEvents(rt, qc, self, (award) => void showAward(award));
  }, [qc, self, enabled]);
}

const attached = new WeakMap<object, () => void>();

/** The app-wide passive subscription, once per connection (idempotent); false when no connection is booted yet. */
export function attachAppMilestoneEvents(
  qc: Pick<QueryClient, "invalidateQueries">,
  self: string | null,
  rt: Realtime | null = getRealtime(),
  toast: Toast = (award) => void showAward(award),
): boolean {
  if (!rt) return false;
  if (attached.has(rt)) return true;
  attached.set(rt, subscribeMilestoneEvents(rt, qc, self, toast, { hold: false }));
  return true;
}

export function detachAppMilestoneEvents(rt: Realtime | null = getRealtime()): void {
  if (!rt) return;
  attached.get(rt)?.();
  attached.delete(rt);
}
