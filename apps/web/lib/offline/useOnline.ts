"use client";

// useOnline() (phase-11 plan §8.9, S19, §2.4 "OnlineChip Back online"): one connection state per tab, shared by the
// shell chip, the /offline page, the network-only entry points (useNeedsConnection) and, where TanStack exists, its
// onlineManager (AppSwBoot binds it). The rules are lib/offline/onlineReducer.ts; this module runs them:
//   - `offline` → offline at once; `online` → a probe; every 15 s while offline → a probe; Retry → a probe;
//   - probe = GET /api/health, `cache: "no-store"`, 4 s timeout; ok = P1's envelope `data.ok`;
//   - a query that failed with a network error while the browser says online → a probe (captive portal: two
//     failures in a row → offline);
//   - the "Checking…" state lasts at least 1.4 s on screen (the /offline page's button), so it never flashes.
// No React Query, no Clerk: the static /offline page uses it too. Listeners attach on the first subscriber.
import { useSyncExternalStore } from "react";
import {
  CHECKING_MIN_MS,
  healthOk,
  initialOnlineState,
  isOnlineStatus,
  onlineReducer,
  probeDue,
  PROBE_TIMEOUT_MS,
  type OnlineEvent,
  type OnlineState,
} from "./onlineReducer";

export const HEALTH_URL = "/api/health";

export interface OnlineEnv {
  now(): number;
  navigatorOnline(): boolean;
  probe(): Promise<boolean>;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
  wait(ms: number): Promise<void>;
  listen(onOnline: () => void, onOffline: () => void): () => void;
}

export async function probeHealth(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const signal = typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(PROBE_TIMEOUT_MS) : undefined;
    const res = await fetchImpl(HEALTH_URL, { cache: "no-store", credentials: "omit", signal });
    const body: unknown = await res.json().catch(() => null);
    return healthOk(res.status, body);
  } catch {
    return false;
  }
}

const browserEnv: OnlineEnv = {
  now: () => Date.now(),
  navigatorOnline: () => typeof navigator === "undefined" || navigator.onLine !== false,
  probe: () => probeHealth(),
  setInterval: (fn, ms) => window.setInterval(fn, ms),
  clearInterval: (id) => window.clearInterval(id as number),
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  listen: (onOnline, onOffline) => {
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  },
};

export type OnlineStore = {
  getState(): OnlineState;
  subscribe(fn: () => void): () => void;
  /**
   * Probe now (Retry, a failed query). `minChecking` keeps "checking" on screen at least 1.4 s. Resolves with the
   * probe's answer (null when another probe was already running).
   */
  probe(opts?: { minChecking?: boolean }): Promise<boolean | null>;
  /** A request failed with a network error: check whether the app is still reachable. */
  reportNetworkError(): void;
};

export function createOnlineStore(env: OnlineEnv): OnlineStore {
  let state: OnlineState = initialOnlineState(env.navigatorOnline(), env.now());
  const subs = new Set<() => void>();
  let stop: (() => void) | null = null;

  const dispatch = (e: OnlineEvent) => {
    const next = onlineReducer(state, e);
    if (next === state) return;
    state = next;
    for (const fn of subs) fn();
  };

  let inFlight = false;
  const probe = async (opts: { minChecking?: boolean } = {}): Promise<boolean | null> => {
    if (inFlight) return null;
    inFlight = true;
    try {
      const started = env.now();
      const wasOffline = !isOnlineStatus(state.status);
      dispatch({ type: "probe_start", at: started });
      const ok = await env.probe();
      const elapsed = env.now() - started;
      if (wasOffline && (opts.minChecking ?? true) && elapsed < CHECKING_MIN_MS) await env.wait(CHECKING_MIN_MS - elapsed);
      dispatch({ type: ok ? "probe_ok" : "probe_failed", at: env.now() });
      return ok;
    } finally {
      inFlight = false;
    }
  };

  const start = () => {
    // The state may be stale since the last subscriber left.
    if (!env.navigatorOnline() && isOnlineStatus(state.status)) dispatch({ type: "browser_offline", at: env.now() });
    const unlisten = env.listen(
      () => {
        dispatch({ type: "browser_online", at: env.now() });
        void probe();
      },
      () => dispatch({ type: "browser_offline", at: env.now() }),
    );
    const timer = env.setInterval(() => {
      const now = env.now();
      dispatch({ type: "tick", at: now });
      if (probeDue(state, now)) void probe();
      else if (state.status === "online" || state.status === "back_online") {
        // An `offline` event can be missed (a sleeping laptop): trust navigator.onLine when it says offline.
        if (!env.navigatorOnline()) dispatch({ type: "browser_offline", at: now });
      }
    }, 1_000);
    return () => {
      unlisten();
      env.clearInterval(timer);
    };
  };

  return {
    getState: () => state,
    subscribe(fn) {
      subs.add(fn);
      if (subs.size === 1) stop = start();
      return () => {
        subs.delete(fn);
        if (subs.size === 0 && stop) {
          stop();
          stop = null;
        }
      };
    },
    probe,
    reportNetworkError() {
      if (isOnlineStatus(state.status)) void probe({ minChecking: false });
    },
  };
}

let singleton: OnlineStore | null = null;
/** The tab's store (browser only). */
export function onlineStore(): OnlineStore {
  singleton ??= createOnlineStore(browserEnv);
  return singleton;
}

const SERVER_STATE: OnlineState = initialOnlineState(true, 0);
const noop = () => () => {};

/** The connection state (server render: online). */
export function useOnlineState(): OnlineState {
  const store = typeof window === "undefined" ? null : onlineStore();
  return useSyncExternalStore(store ? store.subscribe : noop, store ? store.getState : () => SERVER_STATE, () => SERVER_STATE);
}

/** True while the app can reach the server ("online" or "back_online"). */
export function useOnline(): boolean {
  return isOnlineStatus(useOnlineState().status);
}

/** Network-only entry points (Find opponent, Challenge, Ask coach, Import, Sync) render disabled when true. */
export function useNeedsConnection(): boolean {
  return !useOnline();
}

/** The disabled entry point's tooltip / description (S19). */
export const NEEDS_CONNECTION = "Needs a connection";
