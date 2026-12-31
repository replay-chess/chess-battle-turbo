"use client";
// The signed-in tab's app-wide tournament reminder (phase-12 plan §1.1 "Reminders: an in-app toast (always)", §7.7
// `tournament:starting_soon`, D12-10): the socket's T−5 min timer emits `{ slug, name, startsAt }` to every
// participant's `user:` room, and this listener shows "{name} starts in 5 minutes" with [Open Lobby] on whatever page
// the tab is on (the lobby included). It attaches passively to the tab's connection, now and whenever one is booted
// later, and never opens the socket: the `user` hold belongs to the screens and the Play hub's app-wide listener.
// One toast per start time (the id carries `startsAt`). Also "Your tournament game is ready" with [Go to Game] when a
// match arrives while the tab is on another page (§5.4). Mounted by the (app) layout through <TournamentIslands/> for
// signed-in viewers while `tournaments-v3` is on. Renders nothing.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { notify } from "@/components/ui/toast";
import { getRealtime, onRealtimeBooted, type RealtimeConnection } from "@/lib/realtime/connection";
import {
  GO_TO_GAME,
  isOnArena,
  OPEN_LOBBY,
  PAIRED_TOAST,
  pairedFrameOf,
  pairedToastId,
  startingSoonFrameOf,
  startingSoonToast,
  startingSoonToastId,
} from "@/lib/realtime/handlers/tournaments";

export function TournamentUserEvents(): null {
  const router = useRouter();
  useEffect(() => {
    const offs = new Map<RealtimeConnection, (() => void)[]>();
    const listen = (rt: RealtimeConnection | null) => {
      if (!rt || offs.has(rt)) return;
      offs.set(rt, [
        rt.on<unknown>("tournament:starting_soon", (raw) => {
          if (raw && typeof raw === "object" && typeof (raw as { useq?: unknown }).useq === "number") rt.noteUseq((raw as { useq: number }).useq);
          const f = startingSoonFrameOf(raw);
          if (!f) return;
          notify.info(startingSoonToast(f.name), {
            id: startingSoonToastId(f.slug, f.startsAt),
            action: { label: OPEN_LOBBY, onClick: () => router.push(`/t/${f.slug}`) },
          });
        }),
        // "Your tournament game is ready" on any other page of the tab (§5.4 "Paired": a tab not on that arena shows
        // the toast with Go to Game; verify plan-completeness 5). The arena page handles its own match (the match card,
        // or this same toast while hidden); the shared toast id keeps one toast per game.
        rt.on<unknown>("tournament:paired", (raw) => {
          if (raw && typeof raw === "object" && typeof (raw as { useq?: unknown }).useq === "number") rt.noteUseq((raw as { useq: number }).useq);
          const f = pairedFrameOf(raw);
          if (!f || isOnArena(window.location.pathname, f.slug)) return;
          notify.info(PAIRED_TOAST, { id: pairedToastId(f.gameRef), action: { label: GO_TO_GAME, onClick: () => router.push(`/game/${f.gameRef}`) } });
        }),
      ]);
    };
    listen(getRealtime());
    const off = onRealtimeBooted(listen);
    return () => {
      off();
      for (const stops of offs.values()) for (const stop of stops) stop();
      offs.clear();
    };
  }, [router]);
  return null;
}
