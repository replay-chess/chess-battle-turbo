// Watching another player's presence (phase-10 plan §5.2 "Presence", §7.4, §8.8; D8): `presence:watch` with the
// ticket PLY-7 signed for this viewer and target, `presence:state` frames into local state, `presence:unwatch` on
// unmount. Re-watched after every reconnect (the connection's `room()`); a ticket older than 9 minutes is refreshed by
// refetching PLY-7 (the caller passes the new ticket). Never server-rendered, no HTTP polling: while the socket is down
// the dot is simply hidden.
import { useEffect, useRef, useState } from "react";
import type { PresenceState } from "@repo/contracts/socket/presence";
import { getRealtime } from "@/lib/realtime/connection";

/** = CT/socket/presence.ts PRESENCE_TICKET_REFRESH_MS (a value import would pull zod into the page; usePresence.test.ts pins them equal). */
export const TICKET_REFRESH_MS = 9 * 60_000;

export type PresenceView = { online: boolean; activity: PresenceState["activity"] | null };

const OFFLINE: PresenceView = { online: false, activity: null };

/** A `presence:state` frame for `userRef`, or null. */
export function presenceFrameFor(frame: unknown, userRef: string): PresenceView | null {
  if (!frame || typeof frame !== "object") return null;
  const f = frame as Partial<PresenceState>;
  if (f.userRef !== userRef || typeof f.online !== "boolean") return null;
  return { online: f.online, activity: f.online && f.activity ? f.activity : null };
}

/**
 * Presence of one player. `ticket` null (no access, a block, a non-member viewer, self) → never watches. `onStale`
 * runs when the ticket is about to expire (the caller refetches PLY-7).
 */
export function usePresence(userRef: string | null, ticket: string | null, onStale?: () => void): PresenceView {
  const [view, setView] = useState<PresenceView>(OFFLINE);
  // The latest callback, outside the effect's dependencies: a new closure every render must not re-watch (each re-run
  // is an unwatch + watch pair against the socket's watch rate).
  const staleRef = useRef(onStale);
  useEffect(() => {
    staleRef.current = onStale;
  });

  useEffect(() => {
    if (!userRef || !ticket) return;
    const rt = getRealtime();
    if (!rt) return;
    const release = rt.acquire("user");
    const off = rt.on<unknown>("presence:state", (frame) => {
      const next = presenceFrameFor(frame, userRef);
      if (next) setView(next);
    });
    const leave = rt.room(
      `presence:${userRef}`,
      async () => {
        try {
          const ack = await rt.command("presence:watch", { targets: [{ userRef, ticket }] });
          if (ack.ok) {
            const state = ack.states.find((s) => s.userRef === userRef);
            setView(state ? { online: state.online, activity: state.online && state.activity ? state.activity : null } : OFFLINE);
          }
        } catch {
          // Not connected or a timeout: the next (re)connect watches again.
        }
      },
      () => rt.emit("presence:unwatch", { userRefs: [userRef] }),
    );
    const refresh = setTimeout(() => staleRef.current?.(), TICKET_REFRESH_MS);
    return () => {
      clearTimeout(refresh);
      leave();
      off();
      release();
      setView(OFFLINE);
    };
  }, [userRef, ticket]);

  return view;
}
