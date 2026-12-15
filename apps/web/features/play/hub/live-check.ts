"use client";
// The hub's "game in progress" banner is checked against the game itself (fix-r3, staging 2026-12-04 N1: right after
// a game ended, `/play?tab=friend` said "You have a game in progress · Return to Game" for an older, COMPLETED game).
//
// The server render is right when it is made (`getLiveGameFor` reads IN_PROGRESS rows only), but the same page can be
// shown again later without a new render: Back restores the router's cached payload, the browser's back-forward cache
// restores the whole page, the service worker answers a stall with a saved copy. So the hub never trusts a banner it
// did not just see confirmed: on mount (and when the page is restored from the back-forward cache) it reads the named
// game (`GET /api/games/{ref}`, the same snapshot the game page loads); a game that is no longer open loses the banner
// at once and the page re-renders from the server (router.refresh) for everything else it may hold. An answer that is
// not a snapshot (a network error, a 5xx) keeps the banner: the create itself is still refused by the server.
import { fillPath } from "@repo/contracts/http/endpoint";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { ApiError } from "@/lib/api/errors";
import { getRealtime, onRealtimeBooted, type RealtimeConnection } from "@/lib/realtime/connection";
import { isQueueingHere, matchedGameRef, QUEUE_MATCHED } from "@/lib/realtime/handlers/queue";

/** Statuses in which a human game still makes its players busy (lib/play/live-game.ts). */
const OPEN = new Set(["WAITING_FOR_OPPONENT", "IN_PROGRESS"]);

/** "open" | "ended" | "unknown" for the named game. Never throws. */
export async function liveGameState(ref: string, fetchSnapshot: (ref: string) => Promise<{ status?: string } | null> = readSnapshot): Promise<"open" | "ended" | "unknown"> {
  try {
    const snap = await fetchSnapshot(ref);
    if (!snap?.status) return "unknown";
    return OPEN.has(snap.status) ? "open" : "ended";
  } catch (err) {
    // The game is gone or not the viewer's any more: nothing to return to.
    if (err instanceof ApiError && (err.status === 404 || err.status === 403)) return "ended";
    return "unknown";
  }
}

async function readSnapshot(ref: string): Promise<{ status?: string } | null> {
  const { data } = await api(fillPath(endpoints.gameDetail, { ref }), { timeoutMs: 8_000 });
  const snapshot = (data as { snapshot?: { status?: string } } | null)?.snapshot;
  return snapshot ?? null;
}

/** Re-check period while a banner is shown (a missed realtime event still heals). */
export const LIVE_RECHECK_MS = 15_000;

const REF = /^c[a-z0-9]{20,31}$/;

/** `gameRef` of a user-room frame (`games:changed`, `challenge:accepted`), or null. */
export function frameGameRef(raw: unknown): string | null {
  const ref = raw && typeof raw === "object" ? (raw as { gameRef?: unknown }).gameRef : undefined;
  return typeof ref === "string" && REF.test(ref) ? ref : null;
}

type Banner = { ref: string; opponentName: string | null };

/**
 * The hub's live game, kept current without a navigation (fix-r3 follow-up, two-player pass on 98637e74: a Friend tab
 * opened during a game kept "You have a game in progress" and the disabled Create Challenge Link for 40 s and more
 * after the game ended by abandonment, for both players; the check ran on mount and on back-forward restore only).
 *   - The game ended: the socket sends `games:changed {gameRef}` to both players' user rooms once the end committed
 *     (apps/web-socket analysis/afterEnd.ts, finish and abort alike): the named game is checked at once and the banner
 *     goes; the page re-renders from the server. A missed frame heals on the next visibility change or focus, and every
 *     LIVE_RECHECK_MS while a banner is shown.
 *   - A game started elsewhere: `challenge:accepted` (the creator's link was accepted) and `queue:matched` from another
 *     tab name the new game: the banner shows and Online / Create are blocked at once (before, only the next click's
 *     409 told).
 * `set` is the 409 path (the server named the game). Returns the banner's game, or null.
 */
export function useLiveGameBanner(initial: Banner | null, enabled = true): [Banner | null, (b: Banner | null) => void] {
  const router = useRouter();
  const [banner, setBanner] = useState<Banner | null>(initial);
  const current = useRef(banner);
  useEffect(() => {
    current.current = banner;
  });
  // A server re-render (router.refresh) brings the page's own answer.
  const initialRef = initial?.ref ?? null;
  const initialName = initial?.opponentName ?? null;
  useEffect(() => {
    setBanner(initialRef ? { ref: initialRef, opponentName: initialName } : null);
  }, [initialRef, initialName]);

  const ref = banner?.ref ?? null;
  // The named game is checked on mount, on back-forward restore, on focus / visibility, and on a slow interval.
  useEffect(() => {
    if (!enabled || !ref) return;
    let alive = true;
    const check = () => {
      void liveGameState(ref).then((state) => {
        if (!alive || state !== "ended" || current.current?.ref !== ref) return;
        setBanner(null);
        router.refresh();
      });
    };
    check();
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) check();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("pageshow", onShow);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(check, LIVE_RECHECK_MS);
    return () => {
      alive = false;
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [ref, enabled, router]);

  // The realtime signals (the user room; the hub page boots the socket, possibly after this mounted).
  useEffect(() => {
    if (!enabled) return;
    let detach: (() => void) | null = null;
    const attach = (rt: RealtimeConnection) => {
      if (detach) return;
      const release = rt.acquire("user");
      const offs = [
        rt.on<unknown>("games:changed", (raw) => {
          const gameRef = frameGameRef(raw);
          const shown = current.current?.ref;
          if (!gameRef || gameRef !== shown) return;
          void liveGameState(gameRef).then((state) => {
            if (state !== "ended" || current.current?.ref !== gameRef) return;
            setBanner(null);
            router.refresh();
          });
        }),
        rt.on<unknown>("challenge:accepted", (raw) => {
          const gameRef = frameGameRef(raw);
          if (!gameRef) return;
          const by = (raw as { by?: { displayName?: unknown } }).by?.displayName;
          setBanner({ ref: gameRef, opponentName: typeof by === "string" && by.trim() ? by.trim() : null });
        }),
        rt.on<unknown>(QUEUE_MATCHED, (raw) => {
          if (isQueueingHere()) return;
          const gameRef = matchedGameRef(raw);
          if (gameRef) setBanner((b) => (b?.ref === gameRef ? b : { ref: gameRef, opponentName: null }));
        }),
      ];
      detach = () => {
        for (const off of offs) off();
        release();
      };
    };
    const rt = getRealtime();
    const offBoot = rt ? null : onRealtimeBooted(attach);
    if (rt) attach(rt);
    return () => {
      offBoot?.();
      detach?.();
    };
  }, [enabled, router]);

  return [banner, setBanner];
}
