"use client";

// The browser engine (phase-02 plan 5.3.2, 9.5, 13.1 WP-H): one lazy Stockfish 18 lite worker per tab, shared by
// every bot game the tab opens. Bot games import this file dynamically (useBotEngine's lazyEngineHost), on their first
// `init()` or search, so it is a lazy chunk: PvP and spectator pages never download the engine glue.
//
// The worker is the same-origin shim /workers/engine-shim.js (manifest.ts), which loads the hashed engine from R2
// (NEXT_PUBLIC_ENGINE_BASE_URL) or the origin copy. If the R2 attempt fails as a whole, init retries once with the
// origin copy only. `engine_init {cached, ms, ok, elo_floor, source}` is sent once per init chain; a failure is
// also reported to Sentry. The worker is terminated 60 s after the last bot game released it.

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { withSentry } from "@/lib/sentry/lazy";
import { outboxUser } from "@/lib/offline/active-user";
import { PWA_V3 } from "@/lib/p11/switches";
import type { EventProps } from "@repo/analytics";
import { trackGame } from "@/lib/analytics/game-events";
import { ENGINE_HASH, ENGINE_SW_CACHE, engineUrls, remoteBase } from "./manifest";
import { createEngineClient, type EngineAttempt, type EngineClient, type EngineInitInfo, type EngineProgress } from "./uci";

/** Idle time after the last release before the worker is terminated. */
export const ENGINE_IDLE_TERMINATE_MS = 60_000;

/** Client telemetry for the engine and bot assists (plan 10.1). Never throws; never sends FEN or moves. */
export function trackEngineEvent<N extends "engine_init" | "hint_used" | "undo_used">(name: N, props: EventProps<N>): void {
  trackGame(name, props);
}

/** The shim attempts for this build: R2 first when configured, then the same-origin copy. */
export function engineAttempts(): EngineAttempt[] {
  const remote = remoteBase(undefined, ENGINE_HASH);
  const origin = engineUrls({ remote: null });
  if (!remote) return [{ url: origin.worker, source: "origin" }];
  return [{ url: engineUrls({ remote }).worker, source: "r2" }, { url: origin.worker, source: "origin" }];
}

function spawnWorker(url: string, events: { line(l: string): void; meta(m: Record<string, unknown>): void; error(e: unknown): void }) {
  const w = new Worker(url, { name: "rc-engine" });
  w.onmessage = (e: MessageEvent<unknown>) => {
    const d = e.data;
    if (typeof d === "string") events.line(d);
    else if (d && typeof d === "object") {
      const rc = (d as { rc?: unknown }).rc;
      if (rc === "engine-init" || rc === "engine-progress") events.meta(d as Record<string, unknown>);
    }
  };
  w.onerror = (e: ErrorEvent) => {
    e.preventDefault();
    events.error(new Error(e.message || "engine worker error"));
  };
  w.onmessageerror = () => events.error(new Error("engine worker message error"));
  return { post: (c: string) => w.postMessage(c), terminate: () => w.terminate() };
}

export interface SharedEngine extends EngineClient {
  /** Keeps the worker alive while a bot game is open; returns the release. */
  retain(): () => void;
  /** Clears a failure, drops the engine files from the Service Worker cache and starts over ("Try again"). */
  retry(): Promise<EngineInitInfo>;
  /** Download progress of the engine files (null when none is in flight); returns the unsubscribe. */
  subscribeProgress(listener: (progress: EngineProgress | null) => void): () => void;
}

function createSharedEngine(): SharedEngine {
  const progressListeners = new Set<(progress: EngineProgress | null) => void>();
  const client = createEngineClient({
    spawn: spawnWorker,
    attempts: engineAttempts,
    now: () => performance.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    onProgress: (p) => {
      for (const l of progressListeners) l(p);
    },
    onInit: (r) => {
      if (r.ok) {
        // Phase 11 (plan S19, client-data-layer §7.5; NEXT_PUBLIC_PWA_V3): the engine works on this device, for the
        // /offline page's "Play vs bot" row (lazy: nothing extra loads with the engine).
        const member = PWA_V3 ? outboxUser() : null;
        if (member) void import("@/lib/offline/idb").then((m) => m.writeSnapshot(member, "engine:ready", { v: 1, savedAt: Date.now() }));
        trackEngineEvent("engine_init", {
          ok: true,
          cached: r.info.cached,
          ms: r.info.ms,
          elo_floor: r.info.eloFloor,
          source: r.info.source,
        });
      } else {
        trackEngineEvent("engine_init", { ok: false, cached: false, ms: r.ms, elo_floor: null, source: r.source });
        withSentry((Sentry) => Sentry.captureException(r.error, { tags: { area: "engine", engine_hash: ENGINE_HASH } }));
      }
    },
  });
  let holds = 0;
  let idle: ReturnType<typeof setTimeout> | null = null;
  return {
    ...client,
    retain() {
      holds++;
      if (idle) {
        clearTimeout(idle);
        idle = null;
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds = Math.max(0, holds - 1);
        if (holds === 0) {
          idle = setTimeout(() => {
            idle = null;
            if (holds === 0) client.dispose();
          }, ENGINE_IDLE_TERMINATE_MS);
        }
      };
    },
    subscribeProgress(listener) {
      progressListeners.add(listener);
      listener(client.progress());
      return () => {
        progressListeners.delete(listener);
      };
    },
    async retry() {
      client.reset();
      await clearEngineCache();
      return client.init();
    },
  };
}

/** Best effort: removes the engine entries from the Service Worker cache (plan 4.7 "clears the cache entry"). */
export async function clearEngineCache(): Promise<void> {
  try {
    if (typeof caches === "undefined") return;
    const cache = await caches.open(ENGINE_SW_CACHE);
    const keys = await cache.keys();
    await Promise.all(keys.filter((r) => r.url.includes("/sf18-")).map((r) => cache.delete(r)));
  } catch {
    // no Cache Storage (private mode, insecure origin)
  }
}

let shared: SharedEngine | null = null;

/** The tab's engine. Creating it starts nothing: the worker spawns on the first `init()` or search. */
export function getEngine(): SharedEngine {
  if (typeof window === "undefined") throw new Error("getEngine() is browser-only");
  shared ??= createSharedEngine();
  return shared;
}

const EngineContext = createContext<SharedEngine | null>(null);

/**
 * Optional provider for screens that want the engine through context (P3/P8 analysis surfaces reuse it). It
 * holds the worker while mounted; bot games use `getEngine()` through useBotEngine and do not need it.
 */
export function EngineProvider({ children, warm = false }: { children: ReactNode; warm?: boolean }) {
  const [engine, setEngine] = useState<SharedEngine | null>(null);
  useEffect(() => {
    const e = getEngine();
    const release = e.retain();
    setEngine(e);
    if (warm) void e.init().catch(() => {});
    return release;
  }, [warm]);
  return <EngineContext.Provider value={engine}>{children}</EngineContext.Provider>;
}

/** The engine from the nearest EngineProvider (null until it mounted on the client). */
export function useEngine(): SharedEngine | null {
  return useContext(EngineContext);
}
