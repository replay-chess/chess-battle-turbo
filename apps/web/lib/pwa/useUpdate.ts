"use client";

// The update prompt's engine (phase-11 plan §8.8, S23, D13): detects a new version, defers it while a game is live,
// and applies it. The rules are lib/pwa/update-machine.ts; this module runs them in the browser, once per tab.
//
// Detection: the service worker's `waiting` / `updatefound`, the build-id poll (`GET /api/health` on `visible`, at most
// every 30 min, compared with this bundle's NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA), the socket's `upgrade_required`, and a
// ChunkLoadError that outlived P1's retries (lib/pwa/chunk-retry.ts). Live game: lib/system/activity.ts.
// Applying: `rc:save-drafts` is dispatched on window (forms with drafts write them to sessionStorage), then the waiting
// worker gets SKIP_WAITING and `controllerchange` reloads the tab, or the tab reloads at once when no worker waits.
// Later: sessionStorage `rc.update.later`; the waiting worker is told to take over when the tab leaves by a full
// navigation (`pagehide`), never while a game is live.
// Test builds with the telemetry sink also get `window.__rcTestSw` (test hook `test-sw`, lib/test-hooks/registry.ts):
// `waiting()` stands in for a waiting worker, so the e2e update spec can drive a real game through the prompt.
import { useSyncExternalStore } from "react";
import { BUILD_ID } from "@/lib/api/client";
import { testSwHookAllowed } from "./test-sw";
import { isOwnChunkLoadError } from "@/lib/pwa/chunk-retry";
import { useActivity } from "@/lib/system/activity";
import { trackOffline } from "@/lib/offline/telemetry";
import {
  CHUNK_RELOAD_KEY,
  chunkReloadAllowed,
  INITIAL_UPDATE,
  isNewBuild,
  LATER_KEY,
  SHOWN_KEY,
  shownMarker,
  updateShownAllowed,
  pollDue,
  updateReducer,
  waitedBucket,
  type UpdateEffect,
  type UpdateEvent,
  type UpdateState,
} from "./update-machine";

/** Dispatched on window before an update reload: write drafts to sessionStorage now. */
export const SAVE_DRAFTS_EVENT = "rc:save-drafts";

type TestSw = { waiting(): void; state(): UpdateState["phase"] };

function session(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

class UpdateController {
  private state: UpdateState = INITIAL_UPDATE;
  private subs = new Set<() => void>();
  private started = false;
  private lastPollAt: number | null = null;
  private reloading = false;
  private fakeWaiting = false;
  private reg: ServiceWorkerRegistration | null = null;

  getState = (): UpdateState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    this.start();
    return () => this.subs.delete(fn);
  };

  dispatch = (e: UpdateEvent): void => {
    const { state, effects } = updateReducer(this.state, e, Date.now());
    const changed = state !== this.state;
    this.state = state;
    for (const f of effects) this.run(f);
    if (changed) for (const fn of this.subs) fn();
  };

  private run(f: UpdateEffect): void {
    switch (f.type) {
      case "save_drafts":
        try {
          window.dispatchEvent(new Event(SAVE_DRAFTS_EVENT));
        } catch {
          // a listener's failure must not hold the update
        }
        return;
      case "mark_later": {
        const s = session();
        try {
          if (f.on) s?.setItem(LATER_KEY, "1");
          else s?.removeItem(LATER_KEY);
        } catch {
          // storage full or blocked: Later lasts for this page
        }
        return;
      }
      case "skip_waiting":
        if (this.fakeWaiting) {
          this.reload();
          return;
        }
        if (this.reg?.waiting) this.reg.waiting.postMessage({ type: "SKIP_WAITING" });
        else this.reload();
        return;
      case "reload":
        this.reload();
        return;
      case "reload_once_for_chunk": {
        const s = session();
        const now = Date.now();
        if (!chunkReloadAllowed(s?.getItem(CHUNK_RELOAD_KEY) ?? null, now)) return;
        try {
          s?.setItem(CHUNK_RELOAD_KEY, String(now));
        } catch {
          // without storage the guard is this page only; still reload once
        }
        this.reload();
        return;
      }
      case "shown": {
        // fix-r29: a waiting update is detected again on every page load until it is applied, and each load sent
        // `pwa_update_shown` (32 in one walk). Once per tab session per waiting update: the update waits on the build
        // this page runs, so that build id is the marker (applying it loads a new build, which may report again).
        const s = session();
        if (!updateShownAllowed(s?.getItem(SHOWN_KEY) ?? null, BUILD_ID)) return;
        try {
          s?.setItem(SHOWN_KEY, shownMarker(BUILD_ID));
        } catch {
          // without storage: once per page load, as before
        }
        trackOffline("pwa_update_shown", { source: f.source, deferred_in_game: f.deferredInGame });
        return;
      }
      case "applied":
        trackOffline("pwa_update_applied", { deferred_in_game: f.deferredInGame, waited_ms_bucket: waitedBucket(f.waitedMs) });
        return;
      case "later_chosen":
        trackOffline("pwa_update_later", {});
        return;
    }
  }

  private reload(): void {
    if (this.reloading) return;
    this.reloading = true;
    window.location.reload();
  }

  private start(): void {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    // A "Later" from the previous document is spent: this document is the one it waited for.
    try {
      session()?.removeItem(LATER_KEY);
    } catch {
      // ignore
    }

    // The live game (P2's store binding).
    this.dispatch({ type: "live", ref: useActivity.getState().liveGameRef });
    useActivity.subscribe((s, prev) => {
      if (s.liveGameRef !== prev.liveGameRef) this.dispatch({ type: "live", ref: s.liveGameRef });
    });

    // The service worker.
    if ("serviceWorker" in navigator) {
      const sw = navigator.serviceWorker;
      void sw.getRegistration("/").then((reg) => {
        if (!reg) return;
        this.reg = reg;
        if (reg.waiting && sw.controller) this.dispatch({ type: "detect", source: "sw", at: Date.now(), waiting: true });
        reg.addEventListener("updatefound", () => {
          const w = reg.installing;
          w?.addEventListener("statechange", () => {
            if (w.state === "installed" && sw.controller) this.dispatch({ type: "detect", source: "sw", at: Date.now(), waiting: true });
          });
        });
      }, () => undefined);
      // The first install (no controller before) is not an update; only a change of an existing controller is.
      let hadController = Boolean(sw.controller);
      sw.addEventListener("controllerchange", () => {
        if (hadController) this.dispatch({ type: "controllerchange" });
        hadController = true;
      });
    }

    // The build-id poll.
    const poll = () => {
      if (document.visibilityState !== "visible" || !pollDue(this.lastPollAt, Date.now())) return;
      this.lastPollAt = Date.now();
      void this.reg?.update().catch(() => undefined);
      void fetch("/api/health", { cache: "no-store", credentials: "omit" })
        .then((r) => (r.ok ? (r.json() as Promise<{ data?: { buildId?: string } }>) : null))
        .then((body) => {
          if (isNewBuild(body?.data?.buildId, BUILD_ID)) this.dispatch({ type: "detect", source: "poll", at: Date.now() });
        })
        .catch(() => undefined);
    };
    // The first check counts from now: the page was just loaded, so it is the current build.
    this.lastPollAt = Date.now();
    document.addEventListener("visibilitychange", poll);

    // The socket refused this build (P2: connect_error "upgrade_required").
    void import("@/lib/realtime/connection").then(({ getRealtime }) => {
      let watched: ReturnType<typeof getRealtime> = null;
      const watch = () => {
        const rt = getRealtime();
        if (!rt || rt === watched) return;
        watched = rt;
        const check = () => {
          if (rt.getState() === "upgrade_required") this.dispatch({ type: "detect", source: "socket", at: Date.now() });
        };
        rt.subscribe(check);
        check();
      };
      watch();
      // RealtimeBoot creates the connection when a page needs it; look again when the tab comes back.
      document.addEventListener("visibilitychange", watch);
      window.setInterval(watch, 5_000);
    }, () => undefined);

    // A chunk the deploy removed (after P1's three retries).
    // Not while offline (FIX-1): a chunk that failed for want of a connection is no deploy, and the reload would swap the
    // page (an offline drill and its outbox) for the worker's /offline fallback (regression r1 offline-outbox T8).
    // Only this build's chunks: a chunk of Clerk's UI bundle says nothing about a deploy (isOwnChunkLoadError).
    const onChunk = (err: unknown) => {
      if (navigator.onLine === false) return;
      if (isOwnChunkLoadError(err)) this.dispatch({ type: "detect", source: "chunk", at: Date.now() });
    };
    window.addEventListener("error", (e) => onChunk(e.error));
    window.addEventListener("unhandledrejection", (e) => onChunk(e.reason));

    // Later is applied when the tab leaves by a full navigation.
    window.addEventListener("pagehide", () => this.dispatch({ type: "hard_navigation" }));

    if (testSwHookAllowed()) {
      const hook: TestSw = {
        waiting: () => {
          this.fakeWaiting = true;
          this.dispatch({ type: "detect", source: "sw", at: Date.now(), waiting: true });
        },
        state: () => this.state.phase,
      };
      (window as unknown as { __rcTestSw?: TestSw }).__rcTestSw = hook;
    }
  }

  refresh = () => this.dispatch({ type: "refresh" });
  later = () => this.dispatch({ type: "later" });
  reopen = () => this.dispatch({ type: "reopen" });
}

let controller: UpdateController | null = null;
function updates(): UpdateController {
  controller ??= new UpdateController();
  return controller;
}

const SERVER = INITIAL_UPDATE;
const noop = () => () => {};

export type UpdateApi = { state: UpdateState; refresh: () => void; later: () => void; reopen: () => void };

/** The tab's update state and actions (the card, the chip). */
export function useUpdate(): UpdateApi {
  const c = typeof window === "undefined" ? null : updates();
  const state = useSyncExternalStore(c ? c.subscribe : noop, c ? c.getState : () => SERVER, () => SERVER);
  return {
    state,
    refresh: () => c?.refresh(),
    later: () => c?.later(),
    reopen: () => c?.reopen(),
  };
}
