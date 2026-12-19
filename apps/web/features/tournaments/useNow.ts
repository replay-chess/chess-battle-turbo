"use client";
// The one 1 s ticker of the tournament screens (phase-12 plan §5.9, CDL §5.9): every countdown, phase pill and search
// timer reads the same clock, so one tab runs one timer however many clocks it shows. It replaces the legacy screens'
// three countdown setIntervals and is the only timer in features/tournaments (ESLint forbids setInterval there).
// Chained setTimeouts aligned to the next whole second, started by the first subscriber and stopped by the last.
//
// Times are on the SERVER clock: every payload carries `serverNow`, and the offset `serverNow − Date.now()` captured at
// the first client render is added to the wall clock (§5.3 step 1), so a countdown agrees with the server whatever the
// device's clock says. The server render and hydration read `serverNow` itself (no hydration mismatch); `frozenNow`
// (the demo route, screenshots) never ticks.
import { useState, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let now = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

function schedule(): void {
  const t = Date.now();
  now = t;
  timer = setTimeout(
    () => {
      timer = null;
      if (!listeners.size) return;
      schedule();
      for (const l of listeners) l();
    },
    1000 - (t % 1000) + 5,
  );
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  if (!timer) schedule();
  return () => {
    listeners.delete(fn);
    if (!listeners.size && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

/** Cached between ticks (useSyncExternalStore needs a stable snapshot). */
const read = () => (now ||= Date.now());
const SERVER = -1;
const readServer = () => SERVER;
const noopSubscribe = () => () => {};

/**
 * The current time on the server clock in ms, re-rendering once a second. `serverNow` (from the payload) is the value
 * of the server render and of hydration and fixes the clock offset; `frozenNow` pins the clock (demos).
 */
export function useNow(opts: { serverNow?: number | null; frozenNow?: number } = {}): number {
  const { serverNow, frozenNow } = opts;
  const [offset] = useState(() => (typeof window === "undefined" || !serverNow ? 0 : serverNow - Date.now()));
  const t = useSyncExternalStore(frozenNow === undefined ? subscribe : noopSubscribe, read, readServer);
  if (frozenNow !== undefined) return frozenNow;
  if (t === SERVER) return serverNow ?? 0;
  return t + offset;
}

/** The server clock now, outside React (an event handler): the wall clock plus the offset `serverNow` gave. */
export function serverClock(serverNow: number | null | undefined, capturedAt: number, at: number = Date.now()): number {
  return serverNow ? serverNow + (at - capturedAt) : at;
}
