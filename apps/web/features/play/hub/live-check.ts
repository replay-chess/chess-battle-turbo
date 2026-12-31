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

type SnapshotFacts = {
  status?: string;
  mode?: string;
  you?: { role?: string; color?: "w" | "b" | null };
  players?: Partial<Record<"w" | "b", { displayName?: string }>>;
};

async function readSnapshot(ref: string): Promise<SnapshotFacts | null> {
  const { data } = await api(fillPath(endpoints.gameDetail, { ref }), { timeoutMs: 8_000 });
  const snapshot = (data as { snapshot?: SnapshotFacts } | null)?.snapshot;
  return snapshot ?? null;
}

/** Engine games never make a member busy for the hub (lib/play/live-game.ts reads human games only). */
const ENGINE_MODES = new Set(["BOT", "LEGEND_BOT"]);

/**
 * The banner of a game that STARTED elsewhere (fix-r5 F7, staging 2026-12-16 N3: a hub tab opened before the game showed
 * nothing when the member accepted a link in another tab, or when a rematch started): an open human game the viewer
 * plays, with the opponent's name; null for anything else (an ended game, an engine game, a spectated one). Never throws.
 */
export async function startedGameBanner(ref: string, fetchSnapshot: (ref: string) => Promise<SnapshotFacts | null> = readSnapshot): Promise<Banner | null> {
  try {
    const snap = await fetchSnapshot(ref);
    if (!snap?.status || !OPEN.has(snap.status) || (snap.mode && ENGINE_MODES.has(snap.mode)) || snap.you?.role !== "player") return null;
    const me = snap.you.color;
    const other = me === "w" ? "b" : me === "b" ? "w" : null;
    const name = other ? snap.players?.[other]?.displayName?.trim() : "";
    return { ref, opponentName: name ? name : null };
  } catch {
    return null;
  }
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
 * The banner of a `queue:matched` frame (fix-r6, staging A7: a queue match's banner read only "You have a game in
 * progress.", without the opponent the frame already names). Null when the frame names no game.
 */
export function matchedBanner(raw: unknown): Banner | null {
  const ref = matchedGameRef(raw);
  if (!ref) return null;
  const name = (raw as { opponent?: { displayName?: unknown } }).opponent?.displayName;
  return { ref, opponentName: typeof name === "string" && name.trim() ? name.trim() : null };
}

/**
 * The hub's live game, kept current without a navigation (fix-r3 follow-up, two-player pass on 98637e74: a Friend tab
 * opened during a game kept "You have a game in progress" and the disabled Create Challenge Link for 40 s and more
 * after the game ended by abandonment, for both players; the check ran on mount and on back-forward restore only).
 *   - The game ended: the socket sends `games:changed {gameRef}` to both players' user rooms once the end committed
 *     (apps/web-socket analysis/afterEnd.ts, finish and abort alike): the named game is checked at once and the banner
 *     goes; the page re-renders from the server. A missed frame heals on the next visibility change or focus, and every
 *     LIVE_RECHECK_MS while a banner is shown.
 *   - A game started elsewhere: `challenge:accepted` (the creator's link was accepted), `queue:matched` from another
 *     tab, and `games:changed` naming an open human game (fix-r5 F7: the accepter's own tabs, CHL-3 sends it; a rematch,
 *     the socket sends it to both players) name the new game: the banner shows and Online / Create are blocked at once
 *     (before, only the next click's 409 told).
 * `set` is the 409 path (the server named the game). Returns the banner's game, or null.
 */
export function useLiveGameBanner(initial: Banner | null, enabled = true): [Banner | null, (b: Banner | null) => void] {
  const router = useRouter();
  const [banner, setBanner] = useState<Banner | null>(initial);
  const current = useRef(banner);
  useEffect(() => {
    current.current = banner;
  });
  // A server re-render (router.refresh) brings the page's own answer. fix-r5 F7: a refresh that answers "no live game"
  // only clears the game the server named before; a game that started since (a rematch whose `games:changed` arrived
  // while the refresh after the last game's end was still in flight) keeps its banner.
  const initialRef = initial?.ref ?? null;
  const initialName = initial?.opponentName ?? null;
  const lastInitial = useRef(initialRef);
  useEffect(() => {
    const previous = lastInitial.current;
    lastInitial.current = initialRef;
    if (initialRef) setBanner({ ref: initialRef, opponentName: initialName });
    else setBanner((b) => (b && b.ref !== previous ? b : null));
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
          if (!gameRef) return;
          // Another game than the one shown: one that started elsewhere (accepted in another tab, a rematch) shows
          // the banner; an ended or engine game changes nothing.
          if (gameRef !== shown) {
            void startedGameBanner(gameRef).then((b) => {
              if (b && current.current?.ref !== b.ref) setBanner(b);
            });
            return;
          }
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
          const next = matchedBanner(raw);
          if (next) setBanner((b) => (b?.ref === next.ref && b.opponentName ? b : next));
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
