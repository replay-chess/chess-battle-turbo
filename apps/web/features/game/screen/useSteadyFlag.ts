"use client";

// fix-r7 (staging run 9: the opponent's result card flip-flopped New Challenge → Rematch → New Challenge in the first
// seconds after the end). Rematch vs New Challenge reads the opponent's presence, and presence flaps for a moment
// around the end (a socket rejoining, a room handing over). A flag shown on screen follows its live value only once
// that value has held for `holdMs`; a flap shorter than that never shows. The first value is the one at mount.
import { useEffect, useState } from "react";

/** Presence must hold this long before the card changes its rematch control. */
export const STEADY_PRESENCE_MS = 3_000;

/**
 * Pure: what the flag shows, given what it shows now, the live value and since when the live value has been what it
 * is (`since`, ms): the live value once it held `holdMs`, else the shown one.
 */
export function steadyValue(shown: boolean, live: boolean, since: number, now: number, holdMs: number): boolean {
  return live === shown || now - since >= holdMs ? live : shown;
}

export function useSteadyFlag(live: boolean, holdMs: number = STEADY_PRESENCE_MS): boolean {
  const [shown, setShown] = useState(live);
  useEffect(() => {
    if (live === shown) return;
    const since = Date.now();
    const id = setTimeout(() => setShown((s) => steadyValue(s, live, since, Date.now(), holdMs)), holdMs);
    return () => clearTimeout(id);
  }, [live, shown, holdMs]);
  return shown;
}
