"use client";
// The creator's share page listens for its own link (phase-09 plan §4.4, §5.3, §5.5): `challenge:accepted` for this
// code → `joined` (the page navigates to the game after 1 s); `challenge:declined` → a toast, the link stays open (D3).
// Missed frames are recovered without polling: the query refetches on window focus (challengeQuery), after a
// reconnect P2 reports as a gap (`resync`), and after any disconnect longer than 5 s.
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "@/lib/api/keys";
import { getRealtime } from "@/lib/realtime/connection";
import { useChallengeEvents, watchChallenge, type ChallengeAcceptedFrame, type ChallengeDeclinedFrame } from "@/lib/realtime/handlers/challenge";

/** A disconnect at least this long refetches the link on reconnect (§5.3). */
export const RECONNECT_REFETCH_MS = 5_000;

export function useChallengeWatch(
  code: string,
  on: { accepted: (ev: ChallengeAcceptedFrame) => void; declined: (ev: ChallengeDeclinedFrame) => void },
  enabled = true,
): void {
  const qc = useQueryClient();
  const refetch = () => void qc.invalidateQueries({ queryKey: qk.games.challenge(code), exact: true });

  useEffect(() => (enabled ? watchChallenge(code) : undefined), [code, enabled]);

  useChallengeEvents({
    enabled,
    filter: (c) => c === code,
    onAccepted: on.accepted,
    onDeclined: on.declined,
    onResync: refetch,
  });

  useEffect(() => {
    const rt = getRealtime();
    if (!rt || !enabled) return;
    let downSince: number | null = null;
    return rt.subscribe(() => {
      const state = rt.getState();
      if (state === "live") {
        if (downSince !== null && Date.now() - downSince >= RECONNECT_REFETCH_MS) {
          void qc.invalidateQueries({ queryKey: qk.games.challenge(code), exact: true });
        }
        downSince = null;
      } else if (downSince === null && (state === "reconnecting" || state === "offline")) {
        downSince = Date.now();
      }
    });
  }, [qc, code, enabled]);
}
