"use client";
// Clocks for the queue screen (phase-09 plan §4.2, §4.3): the searching eyebrow's elapsed time (250 ms ticks; only the
// node that shows it re-renders), the match-found countdown to the server's `startsAt`, and the rate-limit countdown
// that enables Try Again. A demo render passes `frozenNow`, so screenshots and the server render never tick.
import { useEffect, useState } from "react";

export const ELAPSED_TICK_MS = 250;

/** The client clock, re-read every `tickMs` while `active`. */
export function useNowTick(active: boolean, tickMs: number = ELAPSED_TICK_MS, frozenNow?: number): number {
  const [now, setNow] = useState(() => frozenNow ?? Date.now());
  useEffect(() => {
    if (frozenNow !== undefined || !active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), tickMs);
    return () => clearInterval(t);
  }, [active, tickMs, frozenNow]);
  return frozenNow ?? now;
}

/**
 * Milliseconds left until `untilClientMs` (client clock), re-rendering every `tickMs` until it reaches 0, then never
 * again. Null → 0, no timer.
 */
export function useCountdown(untilClientMs: number | null, tickMs: number = ELAPSED_TICK_MS, frozenNow?: number): number {
  const [now, setNow] = useState(() => frozenNow ?? Date.now());
  useEffect(() => {
    if (frozenNow !== undefined || untilClientMs === null) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      const n = Date.now();
      setNow(n);
      if (n < untilClientMs) t = setTimeout(step, Math.min(tickMs, untilClientMs - n));
    };
    step();
    return () => clearTimeout(t);
  }, [untilClientMs, tickMs, frozenNow]);
  if (untilClientMs === null) return 0;
  return Math.max(0, untilClientMs - (frozenNow ?? now));
}
