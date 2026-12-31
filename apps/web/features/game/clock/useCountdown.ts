"use client";

// Countdowns rendered from absolute `endsAt` values on the server clock (P2 plan 5.2.7): study, first move,
// reconnect grace, opponent grace, rematch offer. Ticks every 250 ms only while mounted and not yet at zero.

import { useEffect, useState, useSyncExternalStore } from "react";
import { formatCountdown } from "@repo/game-core/clock/format";

const TICK_MS = 250;

export interface Countdown {
  ms: number;
  /** "0:30" (whole seconds, rounded up). */
  text: string;
  /** 0..1 of `totalMs` elapsed, for the SVG ring's dash offset. */
  progress: number;
}

const noopSubscribe = () => () => {};

/**
 * The first render's clock. `initialNow` (the snapshot's `serverNow`) is only for the hydration render, which must
 * match the server's HTML. fix-r6 (run 8: a rematch prompt showed "1:12" for one frame before "0:30"; the disconnect
 * notice "2:58 to return" before "0:30"): a countdown that mounts later (an offer, a disconnect mid-game) starts from
 * the live clock, never from the snapshot time of the page load, which can be minutes old by then.
 */
export function initialCountdownNow(hydrating: boolean, serverNow: () => number, initialNow?: number): number {
  return hydrating && initialNow !== undefined ? initialNow : serverNow();
}

/**
 * `initialNow` must be the same on the server and the client (the snapshot's `serverNow`) so the first render
 * hydrates; the interval takes over right after. Mounted after hydration, it starts from `serverNow()`.
 */
export function useCountdown(
  endsAt: number | null,
  serverNow: () => number,
  totalMs: number,
  initialNow?: number,
): Countdown {
  // false while hydrating (the server snapshot), true for every render after hydration and for later mounts.
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const [now, setNow] = useState(() => initialCountdownNow(!hydrated, serverNow, initialNow));
  const left = endsAt === null ? 0 : Math.max(0, endsAt - now);

  useEffect(() => {
    if (endsAt === null) return;
    setNow(serverNow());
    const id = setInterval(() => {
      const t = serverNow();
      setNow(t);
      if (t >= endsAt) clearInterval(id);
    }, TICK_MS);
    return () => clearInterval(id);
  }, [endsAt, serverNow]);

  return {
    ms: left,
    text: formatCountdown(left),
    progress: totalMs > 0 ? Math.min(1, Math.max(0, 1 - left / totalMs)) : 1,
  };
}

/** Circumference of the r=15 ring in the design's 36×36 viewBox. */
export const RING_LENGTH = 94.25;
