// The member drill save's runtime (phase-08 plan §5.3 S11, D8-10, signatures §10): LRN-3 and the outbox kind
// `openingDrills`. Loaded lazily by useDrillSave (never in a public page's first-load graph: the api client, the
// IndexedDB outbox and the session refresh only reach a member who drills).
//
// - `saveDrillRun(slug, body)`: refreshes the session cookie if it expired (fresh-token.ts), then LRN-3. Offline (or a
//   transient failure) → the run is queued under the member's ref (`rc.outbox.<ref>.openingDrills`, entry id =
//   `clientAttemptId`, so a replay is idempotent on the server) and the scheduler retries; "Saved on this device".
// - The kind's flusher (`registerOutboxFlusher("openingDrills", …)`) sends the queue one run at a time under the
//   member's outbox lock (the attempts flusher's), drops a run the server refuses for good (409/400/404), and stops on a
//   402/401 with this module's own `kindDenied` event (never P5's `paywall` / `unauthorized` outbox events, which end a
//   training session).
// - `primeDrillSave()`: at idle on a member's drill page: learns the member's ref (GET /api/me, after the same session
//   refresh) so a run finished offline can be queued, and flushes a queue an earlier visit left.
import type { QueryClient } from "@tanstack/react-query";
import { DrillCompleteOut as DrillCompleteOutSchema, type DrillCompleteOut } from "@repo/contracts/http/learn";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { learnPaths } from "@/lib/api/endpoints-learn";
import { qk } from "@/lib/api/keys";
import { ensureFreshSession } from "@/lib/auth/fresh-token";
import { mayFlushFor } from "@/lib/offline/active-user";
import { markStaleEverywhere } from "@/lib/offline/crossTab";
import {
  browserLocks,
  createKindScheduler,
  enqueueKind,
  getOutboxStorage,
  kindHinted,
  pendingKind,
  registerOutboxFlusher,
  removeKindIds,
  type KindFlushOutcome,
  type LockRunner,
  type OutboxStorage,
} from "@/lib/offline/outbox";
import { classifyDrillFailure, DRILL_OUTBOX_KIND, hintedDrillRefs, stateAfterFailure, type DrillOutboxItem, type DrillSaveBody, type DrillSaveState } from "./drill-save-core";
import { crumbFlush } from "@/lib/learn/breadcrumbs";

/** A queued run is retried this long after the last enqueue when nothing else triggers a flush. */
export const DRILL_IDLE_FLUSH_MS = 4_000;

export type DrillCard = DrillCompleteOut["card"];

// ── Events (this kind's own; listeners never throw into the outbox) ───────────────────────────────────────────────
export type DrillSaveEvent =
  | { type: "saved"; slug: string; clientAttemptId: string; card: DrillCard }
  | { type: "dropped"; slug: string; clientAttemptId: string }
  /** The whole `openingDrills` flush refused by membership (402) or the session (401): the queue is kept. */
  | { type: "kindDenied"; kind: typeof DRILL_OUTBOX_KIND; reason: "paywall" | "unauthorized" };

const listeners = new Set<(e: DrillSaveEvent) => void>();

export function subscribeDrillSave(fn: (e: DrillSaveEvent) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

function emit(e: DrillSaveEvent): void {
  for (const fn of listeners) {
    try {
      fn(e);
    } catch {
      // A listener never stops a flush.
    }
  }
}

// ── LRN-3 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export type DrillSender = (slug: string, body: DrillSaveBody, opts: { keepalive: boolean }) => Promise<DrillCard>;

export function drillPath(slug: string): string {
  return learnPaths.learnOpeningDrill.replace("{slug}", encodeURIComponent(slug));
}

/** LRN-3 (the outbox replays it with the same `clientAttemptId`: the server answers the stored card). */
export const sendDrill: DrillSender = async (slug, body, { keepalive }) => {
  const schema = process.env.NODE_ENV === "production" ? undefined : DrillCompleteOutSchema;
  const { data } = await api(drillPath(slug), { method: "POST", body, keepalive, timeoutMs: 10_000, schema });
  return (data as DrillCompleteOut).card;
};

// ── The kind's flusher ────────────────────────────────────────────────────────────────────────────────────────────
export type DrillFlushDeps = { send?: DrillSender; storage?: OutboxStorage; locks?: LockRunner };

/**
 * Sends `userRef`'s queued drills, oldest first, under the member's outbox lock. A run the server applied (or had
 * applied: a replay) leaves the queue with `saved`; a 409/400/404 drops it with `dropped`; a 402/401 stops with
 * `kindDenied`; a network failure stops and keeps everything.
 */
export async function flushOpeningDrills(userRef: string, deps: DrillFlushDeps = {}, opts: { keepalive?: boolean } = {}): Promise<KindFlushOutcome> {
  const storage = deps.storage ?? getOutboxStorage();
  const send = deps.send ?? sendDrill;
  const locks = deps.locks ?? browserLocks;
  const lock = await locks(`rc-outbox:${userRef}`, async (): Promise<KindFlushOutcome> => {
    let sent = 0;
    for (;;) {
      const entries = await pendingKind<DrillOutboxItem>(userRef, DRILL_OUTBOX_KIND, storage);
      const next = [...entries].sort((a, b) => a.at - b.at)[0];
      if (!next) return { status: sent ? "sent" : "empty", sent, pending: 0 };
      try {
        const card = await send(next.item.slug, next.item.body, { keepalive: opts.keepalive === true });
        await removeKindIds(userRef, DRILL_OUTBOX_KIND, new Set([next.id]), storage);
        emit({ type: "saved", slug: next.item.slug, clientAttemptId: next.id, card });
        sent++;
      } catch (err) {
        const f = classifyDrillFailure(err);
        if (f === "drop" || f === "off") {
          await removeKindIds(userRef, DRILL_OUTBOX_KIND, new Set([next.id]), storage);
          emit({ type: "dropped", slug: next.item.slug, clientAttemptId: next.id });
          sent++;
          continue;
        }
        if (f === "paywall" || f === "unauthorized") {
          emit({ type: "kindDenied", kind: DRILL_OUTBOX_KIND, reason: f });
          return { status: f, sent, pending: entries.length };
        }
        return { status: "retry", sent, pending: entries.length };
      }
    }
  });
  return lock.ran ? lock.value : { status: "busy", sent: 0, pending: (await pendingKind(userRef, DRILL_OUTBOX_KIND, storage)).length };
}

/** The flusher registered for the kind (any page that flushes registered kinds sends this member's drills too). */
function memberFlusher(userRef: string, opts: { keepalive?: boolean }): Promise<KindFlushOutcome> {
  if (!mayFlushFor(userRef)) return Promise.resolve({ status: "busy", sent: 0, pending: -1 });
  return crumbFlush("openingDrills", flushOpeningDrills(userRef, {}, opts));
}

const schedulers = new Map<string, ReturnType<typeof createKindScheduler>>();
let onlineHooked = false;

/** The tab's scheduler for this member's drill queue (created once; registers the kind's flusher). */
export function drillScheduler(userRef: string): ReturnType<typeof createKindScheduler> {
  let s = schedulers.get(userRef);
  if (!s) {
    registerOutboxFlusher(DRILL_OUTBOX_KIND, memberFlusher);
    s = createKindScheduler((o) => memberFlusher(userRef, o), { idleMs: DRILL_IDLE_FLUSH_MS });
    schedulers.set(userRef, s);
  }
  if (!onlineHooked && typeof window !== "undefined") {
    onlineHooked = true;
    window.addEventListener("online", () => void flushHintedDrills());
  }
  return s;
}

/** Flushes every queue the localStorage hints show on this device (an earlier visit's offline runs). */
export async function flushHintedDrills(): Promise<void> {
  let refs: string[] = [];
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => k !== null);
    refs = hintedDrillRefs(keys, (k) => localStorage.getItem(k));
  } catch {
    refs = memberRef ? [memberRef] : [];
  }
  for (const ref of refs) if (mayFlushFor(ref)) await drillScheduler(ref).flush();
}

// ── The member's ref (to queue offline) ───────────────────────────────────────────────────────────────────────────
let memberRef: string | null = null;
let refLoading: Promise<string | null> | null = null;

/** The signed-in member's ref (GET /api/me after a session refresh), once per page; null when it cannot be known. */
export function loadMemberRef(): Promise<string | null> {
  if (memberRef) return Promise.resolve(memberRef);
  refLoading ??= (async () => {
    try {
      if ((await ensureFreshSession()) === "unavailable") return null;
      const { data } = await api(endpoints.me, { timeoutMs: 8_000 });
      const ref = (data as { user?: { ref?: unknown } } | null)?.user?.ref;
      memberRef = typeof ref === "string" && ref ? ref : null;
      return memberRef;
    } catch {
      return null;
    } finally {
      refLoading = null;
    }
  })();
  return refLoading;
}

/** At idle on a member's drill page: the ref (for an offline finish) and any queue left by an earlier visit. */
export async function primeDrillSave(): Promise<void> {
  const ref = await loadMemberRef();
  if (ref) drillScheduler(ref);
  await flushHintedDrills();
}

// ── One finished run ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Saves one finished run: LRN-3 now, or the outbox when the network is gone. Resolves to the save state the drill
 * shows (`complete_member` with the server's `dueLabel`, `queued`, `save_failed`, `local` or `denied`); never throws.
 */
export async function saveDrillRun(slug: string, body: DrillSaveBody, deps: { send?: DrillSender } = {}): Promise<DrillSaveState> {
  const send = deps.send ?? sendDrill;
  try {
    await ensureFreshSession();
    const card = await send(slug, body, { keepalive: false });
    return { kind: "complete_member", dueLabel: card.dueLabel };
  } catch (err) {
    const f = classifyDrillFailure(err);
    if (f !== "offline" && f !== "retry") return stateAfterFailure(f, false);
    const ref = memberRef;
    if (!ref) return stateAfterFailure(f, false);
    try {
      await enqueueKind<DrillOutboxItem>(ref, DRILL_OUTBOX_KIND, [{ id: body.clientAttemptId, at: Date.now(), item: { slug, body } }]);
    } catch {
      return stateAfterFailure(f, false);
    }
    drillScheduler(ref).noteEnqueued(false);
    return stateAfterFailure(f, true);
  }
}

/** True when this member has drills waiting on this device (the hint; null when storage is blocked). */
export function drillsQueued(userRef: string): boolean | null {
  return kindHinted(userRef, DRILL_OUTBOX_KIND);
}

/** After a save: Train's hub row and Home change (the card is new or rescheduled). */
export function markDrillSaved(qc: QueryClient): void {
  markStaleEverywhere(qc, [qk.train.today(), qk.home()]);
}
