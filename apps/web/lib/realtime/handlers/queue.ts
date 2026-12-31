// User-room `queue:matched` in the OTHER tabs (phase-09 plan §5.5): the socket sends `queue:matched` to both players'
// user rooms, so every open tab of the member hears it. The tab that queued handles it in its own queue hook (WP-E's
// `useQueue`, which marks itself with `markQueueingHere()` while it searches); every other tab shows the toast "Match
// found in another tab" with Open Game (`/game/<ref>`), once per game. Mounted with the challenge toasts by
// usePlayUserEvents (features/play/challenge/PlayUserEvents.tsx) for signed-in viewers with `play-hub-v3` on.
import { useEffect, useRef } from "react";
import { getRealtime } from "../connection";
import { loadFrameValidator } from "../validate.dev";

export const QUEUE_MATCHED = "queue:matched" as const;
const REF = /^c[a-z0-9]{20,31}$/;

// ── The tab that searches ───────────────────────────────────────────────────────────────────────────────────────────
let queueingHere = 0;

/** The queue screen of THIS tab is searching (it handles `queue:matched` itself); returns the release. */
export function markQueueingHere(): () => void {
  queueingHere++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    queueingHere = Math.max(0, queueingHere - 1);
  };
}

export function isQueueingHere(): boolean {
  return queueingHere > 0;
}

/** The game ref of a `queue:matched` frame, or null (shape-checked: the toast links to it). */
export function matchedGameRef(frame: unknown): string | null {
  if (!frame || typeof frame !== "object") return null;
  const ref = (frame as { gameRef?: unknown }).gameRef;
  return typeof ref === "string" && REF.test(ref) ? ref : null;
}

export const MATCH_ELSEWHERE_TOAST = "Match found in another tab";
export const OPEN_GAME = "Open Game";

/**
 * Calls `onElsewhere(gameRef)` once per game for a match that another tab of this member made. Holds the "user" room
 * while enabled.
 */
export function useQueueElsewhere(onElsewhere: (gameRef: string) => void, enabled = true, epoch?: string): void {
  const latest = useRef(onElsewhere);
  useEffect(() => {
    latest.current = onElsewhere;
  });

  useEffect(() => {
    const rt = getRealtime();
    if (!rt || !enabled) return;
    const release = rt.acquire("user");
    const seen = new Set<string>();
    const off = rt.on<unknown>(QUEUE_MATCHED, (frame) => {
      if (process.env.NODE_ENV !== "production") void loadFrameValidator().then((v) => v?.(QUEUE_MATCHED, frame));
      if (isQueueingHere()) return;
      const ref = matchedGameRef(frame);
      if (!ref || seen.has(ref)) return;
      seen.add(ref);
      latest.current(ref);
    });
    return () => {
      off();
      release();
    };
  }, [enabled, epoch]);
}
