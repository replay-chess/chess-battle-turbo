"use client";

// The lesson player's writes (phase-08 plan §5.3 S7 "Writes", "Flush policy", "Response handling", "Errors"): every
// LRN-2 event the machine emits goes to the member's outbox (`rc-outbox`, kind `lessonEvents`) before anything is sent,
// then to `POST /api/learn/lessons/{slug}/progress`, exactly once per run and seq (the server dedupes replays):
//
//   - nothing is queued until the first Play or board interaction of a run (a page view is not a start);
//   - flush now after a checkpoint or a completion; after 30 s idle otherwise; on `online` and on mount; and on
//     `pagehide` / hidden by `navigator.sendBeacon` (text/plain JSON; the items stay queued until a normal send
//     confirms them);
//   - "Finish Lesson" awaits the flush of `complete` (3 s), then opens S8 with `?run=`; offline it shows the
//     `saving_offline` overlay and finishes on `online`;
//   - a result patches `learn.progress('legend:<slug>')` and `('all')`, marks Train today and Home stale here and in the
//     other tabs; 409 → "This lesson was updated. Reloading…" and a refresh; 402 → the paywall, the queue kept.
//
// The flusher is registered for the kind (`registerOutboxFlusher("lessonEvents", …)`) on first use, so any later
// app-wide flush (lib/offline) sends a queue this tab left behind.
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { LessonEvent, LessonProgressOut, LessonProgressSummary } from "@repo/contracts/http/learn";
import { LessonProgressOut as LessonProgressOutSchema } from "@repo/contracts/http/learn";
import { api } from "@/lib/api/client";
import { learnPaths } from "@/lib/api/endpoints-learn";
import { reactToApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { mayFlushFor } from "@/lib/offline/active-user";
import { markStaleEverywhere } from "@/lib/offline/crossTab";
import {
  createKindScheduler,
  enqueueLessonEvents,
  flushLessonEvents,
  pendingKind,
  registerOutboxFlusher,
  subscribeOutbox,
  type KindFlushOutcome,
  type LessonEventsSender,
  type LessonOutboxItem,
} from "@/lib/offline/outbox";
import { notify } from "@/components/ui/toast";
import { isSummary, mergeProgress } from "./player-state";
import { crumbFlush } from "@/lib/learn/breadcrumbs";

/** Idle flush delay (plan §5.3 S7: "otherwise after 30 s idle"). */
export const LESSON_IDLE_FLUSH_MS = 30_000;
/** "Finish Lesson" waits at most this long for the `complete` flush before it shows the offline overlay. */
export const FINISH_FLUSH_TIMEOUT_MS = 3_000;

export { trackLesson } from "./lesson-telemetry";

// ── The sender (LRN-2) ─────────────────────────────────────────────────────────────────────────────────────────

export function lessonProgressPath(slug: string): string {
  return learnPaths.learnLessonProgress.replace("{slug}", encodeURIComponent(slug));
}

/** LRN-2. `keepalive` → `navigator.sendBeacon` (text/plain JSON; `null` = handed over, no answer). */
export const sendLessonBatch: LessonEventsSender = async (slug, body, { keepalive }) => {
  if (keepalive && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
    const handed = navigator.sendBeacon(lessonProgressPath(slug), new Blob([JSON.stringify(body)], { type: "text/plain;charset=UTF-8" }));
    if (handed) return null;
  }
  const schema = process.env.NODE_ENV === "production" ? undefined : LessonProgressOutSchema;
  const { data } = await api(lessonProgressPath(slug), { method: "POST", body, keepalive, schema });
  return data as LessonProgressOut;
};

/** The flusher of one member's lesson queue, registered for the kind (the outbox lock is the attempts flusher's). */
function memberFlusher(send: LessonEventsSender) {
  return (userRef: string, opts: { keepalive?: boolean }): Promise<KindFlushOutcome> => {
    if (!mayFlushFor(userRef)) return Promise.resolve({ status: "busy", sent: 0, pending: -1 });
    return crumbFlush("lessonEvents", flushLessonEvents(userRef, { send }, opts));
  };
}

const schedulers = new Map<string, ReturnType<typeof createKindScheduler>>();

/** The tab's scheduler for this member's lesson queue (created once; registers the kind's flusher). */
export function lessonScheduler(userRef: string, send: LessonEventsSender = sendLessonBatch) {
  let s = schedulers.get(userRef);
  if (!s) {
    const flush = memberFlusher(send);
    registerOutboxFlusher("lessonEvents", flush);
    s = createKindScheduler((o) => flush(userRef, o), { idleMs: LESSON_IDLE_FLUSH_MS });
    schedulers.set(userRef, s);
  }
  return s;
}

// ── Response handling ──────────────────────────────────────────────────────────────────────────────────────────

export { mergeProgress } from "./player-state";

/** The keys a lesson result makes stale (plan §5.3: Train today, Home). */
const LESSON_STALE_KEYS = [qk.train.today(), qk.home()];

function applyResult(qc: QueryClient, legendSlug: string, slug: string, out: LessonProgressOut): void {
  for (const scope of [`legend:${legendSlug}`, "all"] as const) {
    const key = qk.learn.progress(scope);
    if (isSummary(qc.getQueryData(key))) qc.setQueryData<LessonProgressSummary>(key, (old) => mergeProgress(old, legendSlug, slug, out));
    else void qc.invalidateQueries({ queryKey: key, exact: true });
  }
  markStaleEverywhere(qc, LESSON_STALE_KEYS);
}

// ── The hook ───────────────────────────────────────────────────────────────────────────────────────────────────

export type LessonWrites = {
  /** Queues the run's events after the last queued seq (only once the run is active). */
  record(runId: string, events: readonly LessonEvent[]): void;
  /** The first Play / board interaction of a run: from now on its events are queued (the start first). */
  activate(runId: string, events: readonly LessonEvent[]): void;
  /** "Finish Lesson": resolves true once `complete` of `runId` is on the server, false when offline (overlay). */
  finish(runId: string): Promise<boolean>;
  /** Offline at `done`: the overlay is up until the queue is sent. */
  savingOffline: boolean;
};

/**
 * Wires the player to the outbox. `onSynced` runs when the queue holding `complete` of a run that finished offline is
 * on the server (the player then opens S8).
 */
export function useLessonEvents(o: { userRef: string; slug: string; legendSlug: string; onSynced: (runId: string) => void; onConflict: () => void }): LessonWrites {
  const qc = useQueryClient();
  const queued = useRef<{ runId: string; seq: number; active: boolean }>({ runId: "", seq: 0, active: false });
  /** The last enqueue (IndexedDB is asynchronous): "Finish Lesson" waits for it, so `complete` is queued before the flush. */
  const lastEnqueue = useRef<Promise<unknown>>(Promise.resolve());
  const [savingOffline, setSavingOffline] = useState(false);
  const pendingFinish = useRef<string | null>(null);
  const { userRef, slug, legendSlug } = o;
  const callbacks = useRef({ onSynced: o.onSynced, onConflict: o.onConflict });
  useEffect(() => {
    callbacks.current = { onSynced: o.onSynced, onConflict: o.onConflict };
  });

  useEffect(() => {
    const scheduler = lessonScheduler(userRef);
    const off = subscribeOutbox(userRef, (e) => {
      if (e.type === "lessonResult" && e.slug === slug) applyResult(qc, legendSlug, slug, e.result);
      else if (e.type === "lessonDropped" && e.slug === slug && e.reason === "conflict") {
        notify.info("This lesson was updated. Reloading…");
        callbacks.current.onConflict();
      } else if (e.type === "kindDenied" && e.kind === "lessonEvents") reactToApiError(e.error, { kind: "outbox", queryClient: qc });
      else if (e.type === "kindFlushed" && e.kind === "lessonEvents" && pendingFinish.current) {
        const runId = pendingFinish.current;
        void runSent(userRef, runId).then((sent) => {
          if (!sent || pendingFinish.current !== runId) return;
          pendingFinish.current = null;
          setSavingOffline(false);
          callbacks.current.onSynced(runId);
        });
      }
    });
    // Mount: a queue an earlier visit left behind (an offline completion, a beacon that never arrived).
    void scheduler.flush();
    const onOnline = () => void scheduler.flush();
    const onHidden = () => {
      if (document.visibilityState === "hidden") void scheduler.flush({ keepalive: true });
      else void scheduler.flush();
    };
    const onPageHide = () => void scheduler.flush({ keepalive: true });
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      off();
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onPageHide);
      // A client navigation away (the hub, the legend page): send what this run left, the request outlives the player.
      void scheduler.flush({ keepalive: true });
    };
  }, [userRef, slug, legendSlug, qc]);

  function enqueue(runId: string, events: readonly LessonEvent[]): void {
    const q = queued.current;
    if (q.runId !== runId || !q.active) return;
    const fresh = events.filter((e) => e.seq > q.seq);
    if (!fresh.length) return;
    q.seq = fresh[fresh.length - 1]!.seq;
    const items: LessonOutboxItem[] = fresh.map((event) => ({ slug, runId, event }));
    const urgent = fresh.some((e) => e.type === "checkpoint" || e.type === "complete");
    const write = lastEnqueue.current.then(() => enqueueLessonEvents(userRef, items)).then(() => lessonScheduler(userRef).noteEnqueued(urgent));
    lastEnqueue.current = write.catch(() => undefined);
  }

  return {
    savingOffline,
    record(runId, events) {
      if (queued.current.runId !== runId) queued.current = { runId, seq: 0, active: false };
      enqueue(runId, events);
    },
    activate(runId, events) {
      if (queued.current.runId !== runId || !queued.current.active) queued.current = { runId, seq: 0, active: true };
      enqueue(runId, events);
    },
    async finish(runId) {
      await lastEnqueue.current;
      const scheduler = lessonScheduler(userRef);
      // A flush already in flight may have read the queue before `complete` was in it: then one more.
      const sendRun = async (): Promise<boolean> => {
        for (let i = 0; i < 2; i++) {
          const outcome = await scheduler.flush();
          if (await runSent(userRef, runId)) return true;
          if (outcome.status !== "sent" && outcome.status !== "empty" && outcome.status !== "busy") return false;
        }
        return false;
      };
      const sent = await Promise.race([sendRun(), new Promise<false>((resolve) => setTimeout(() => resolve(false), FINISH_FLUSH_TIMEOUT_MS))]);
      if (sent) return true;
      pendingFinish.current = runId;
      setSavingOffline(true);
      return false;
    },
  };
}

/** No event of `runId` is still queued (its `complete` reached the server). */
async function runSent(userRef: string, runId: string): Promise<boolean> {
  const left = await pendingKind<LessonOutboxItem>(userRef, "lessonEvents");
  return !left.some((e) => e.item.runId === runId);
}
