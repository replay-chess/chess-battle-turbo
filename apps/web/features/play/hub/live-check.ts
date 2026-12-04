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
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { ApiError } from "@/lib/api/errors";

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

/**
 * The banner's game once confirmed open: `candidate` until the check says the game ended, then null (and a server
 * re-render). Re-checked when the page comes back from the back-forward cache.
 */
export function useCheckedLiveGame<T extends { ref: string }>(candidate: T | null, enabled = true): T | null {
  const router = useRouter();
  const [ended, setEnded] = useState<string | null>(null);
  const ref = candidate?.ref ?? null;

  useEffect(() => {
    if (!enabled || !ref) return;
    let alive = true;
    const check = () => {
      void liveGameState(ref).then((state) => {
        if (!alive || state !== "ended") return;
        setEnded(ref);
        router.refresh();
      });
    };
    check();
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) check();
    };
    window.addEventListener("pageshow", onShow);
    return () => {
      alive = false;
      window.removeEventListener("pageshow", onShow);
    };
  }, [ref, enabled, router]);

  return candidate && candidate.ref !== ended ? candidate : null;
}
