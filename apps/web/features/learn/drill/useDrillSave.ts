"use client";

// useDrillSave (phase-08 plan §4 S11 P8b states, §5.3 S11, D8-10): the member save of a finished line drill.
//
//   save(result)   at completion: `saving` → LRN-3 → `complete_member` ("In your review queue · Fri 08:00"),
//                  `save_failed` (Retry), `queued` (offline: outbox kind `openingDrills`, "Saved on this device"),
//                  `local` (LRN-3 answered 404: `learn-v3` is off, P8a's local completion), `denied` (a stale claim's
//                  402/401, handled inline: the page shows the trial CTA, it never redirects away from a public page).
//   retry()        the same run again (the same `clientAttemptId`: the server applies it at most once).
//   reset()        Again: the next run is a new attempt (practice when the card is not due).
//
// Light on purpose: this file holds the state; the api client, the IndexedDB outbox (and its flusher, registered with
// `registerOutboxFlusher`), the session refresh and the kind's own `kindDenied` live in ./drill-outbox, imported only
// when a member's drill page is idle or a run finishes (the public drill pages' bundle rows: plan §9.5).
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { trackLearn, visitorNow } from "@/components/learn/learn-telemetry";
import { drillSaveBody, type DrillSaveBody, type DrillSaveState } from "./drill-save-core";

export type { DrillSaveState } from "./drill-save-core";

type Runtime = typeof import("./drill-outbox");

let runtime: Promise<Runtime> | null = null;
/** The lazy runtime (one chunk, loaded once per page). A failed load (offline before it arrived) can be retried. */
function loadRuntime(): Promise<Runtime> {
  runtime ??= import("./drill-outbox").catch((err: unknown) => {
    runtime = null;
    throw err;
  });
  return runtime;
}

function newAttemptId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
  }
}

/** Runs `fn` when the browser is idle (capped at 2 s), returns the cancel. */
function whenIdle(fn: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(fn, { timeout: 2_000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(fn, 200);
  return () => window.clearTimeout(id);
}

export type DrillSave = {
  /** Null until a run of this mount finished (and after `reset`). */
  state: DrillSaveState | null;
  save(result: { mistakes: number; hintsUsed: number; timeMs: number }): void;
  retry(): void;
  reset(): void;
};

export function useDrillSave(slug: string, { enabled }: { enabled: boolean }): DrillSave {
  const qc = useQueryClient();
  const [state, setState] = useState<DrillSaveState | null>(null);
  const run = useRef<DrillSaveBody | null>(null);

  // A member's drill page: learn the ref (so an offline finish can queue) and flush what an earlier visit left.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const cancel = whenIdle(() => {
      void loadRuntime()
        .then((rt) => (live ? rt.primeDrillSave() : undefined))
        .catch(() => undefined);
    });
    return () => {
      live = false;
      cancel();
    };
  }, [enabled]);

  // A queued run that the flusher sends while the completion is still on screen turns into the member view; a
  // membership refusal of the queue shows the CTA (this kind's own kindDenied).
  const queued = state?.kind === "queued";
  useEffect(() => {
    if (!queued) return;
    let off: () => void = () => undefined;
    let live = true;
    void loadRuntime().then((rt) => {
      if (!live) return;
      off = rt.subscribeDrillSave((e) => {
        const id = run.current?.clientAttemptId;
        if (e.type === "saved" && e.clientAttemptId === id) {
          setState({ kind: "complete_member", dueLabel: e.card.dueLabel });
          rt.markDrillSaved(qc);
        } else if (e.type === "dropped" && e.clientAttemptId === id) {
          setState({ kind: "save_failed" });
        } else if (e.type === "kindDenied") {
          setState({ kind: "denied", reason: e.reason });
        }
      });
    });
    return () => {
      live = false;
      off();
    };
  }, [queued, qc]);

  const send = (body: DrillSaveBody) => {
    setState({ kind: "saving" });
    loadRuntime().then(
      async (rt) => {
        const next = await rt.saveDrillRun(slug, body);
        if (run.current?.clientAttemptId !== body.clientAttemptId) return; // an Again started meanwhile
        setState(next);
        if (next.kind === "complete_member") rt.markDrillSaved(qc);
        if (next.kind === "denied") trackLearn("learn_paywall_hit", { surface: "drill_save", visitor: visitorNow() });
      },
      () => {
        if (run.current?.clientAttemptId === body.clientAttemptId) setState({ kind: "save_failed" });
      },
    );
  };

  return {
    state,
    save(result) {
      const body = drillSaveBody(result, newAttemptId(), new Date());
      run.current = body;
      send(body);
    },
    retry() {
      if (run.current) send(run.current);
    },
    reset() {
      run.current = null;
      setState(null);
    },
  };
}
