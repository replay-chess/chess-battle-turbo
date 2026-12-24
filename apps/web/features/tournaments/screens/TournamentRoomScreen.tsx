"use client";
// `/t/[slug]` (phase-12 plan §4.0 status router, §5.4 "Lobby → live"): the lobby while upcoming or lobby, the live arena
// while live or finishing. `tournament:started` invalidates the snapshot; the refetched phase swaps the lobby for the
// arena in place (same route, no navigation) one second after the lobby showed "Started". `finished` and `cancelled`
// are redirected by the page (P12-E2) before this renders.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { notify } from "@/components/ui/toast";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MyTournamentState, TournamentSnapshot } from "@repo/contracts/http/tournaments";
import { TOURNAMENT_COPY as C } from "../copy";
import { displayPhase } from "../derive";
import { roomRedirect } from "../routing";
import { standingsCacheOf, type StandingsPage } from "../standings";
import { refetchStandings, setArenaAccessCode, tournamentDetailQuery, type ParticipantsPage, withArenaCode } from "../queries";
import { useNow } from "../useNow";
import { LiveArenaScreen, type PhoneView } from "./LiveArenaScreen";
import { LobbyScreen } from "./LobbyScreen";
import type { TournamentViewer } from "./types";

/** The lobby shows "Started · round 1 is pairing now" this long before the arena replaces it. */
export const LOBBY_TO_ARENA_MS = 1_000;

export type TournamentRoomScreenProps = {
  /** fix-r16 item 1: an invite-only arena's code for this viewer's public reads (null: public arena). */
  accessCode?: string | null;
  snapshot: TournamentSnapshot;
  me: MyTournamentState | null;
  /** The lobby's first participants page (lobby phases). */
  participants: ParticipantsPage | null;
  /** The arena's first standings page (live phases). */
  standings: StandingsPage | null;
  viewer: TournamentViewer;
  view?: PhoneView;
};

const EMPTY_PARTICIPANTS: ParticipantsPage = { rows: [], nextCursor: null };

export function TournamentRoomScreen({ snapshot: initial, me, participants, standings, viewer, view, accessCode }: TournamentRoomScreenProps) {
  // Before any query of this render fetches (idempotent).
  setArenaAccessCode(initial.tournament.slug, accessCode);
  const slug = initial.tournament.slug;
  const watched = viewer.kind !== "signed_out";
  const { data } = useQuery({ ...tournamentDetailQuery(slug, watched), initialData: initial });
  const now = useNow({ serverNow: data.serverNow });
  const phase = displayPhase(data.tournament, now);
  const live = phase === "live" || phase === "finishing";
  // A refetched snapshot that says cancelled or finished (the page rendered before it happened, and the socket event was
  // missed, e.g. the watch raced the cancel): leave as the page's status router would. QA: watch-races-cancel.
  const router = useRouter();
  const away = roomRedirect(slug, phase);
  useEffect(() => {
    if (!away) return;
    if (phase === "cancelled") notify.warning(C.cancelledAdminToast, { id: `tn-toast-cancelled-${slug}` });
    router.replace(withArenaCode(slug, away));
  }, [away, phase, slug, router]);
  const [arena, setArena] = useState(live);
  useEffect(() => {
    if (!live || arena) return;
    const t = setTimeout(() => setArena(true), LOBBY_TO_ARENA_MS);
    return () => clearTimeout(t);
  }, [live, arena]);
  // Swapped in from the lobby: the page rendered no standings page, so read page 1 once (the socket's deltas only carry
  // the rows that change; without it the arena listed nobody but the viewer).
  const qc = useQueryClient();
  const swapped = arena && !standings;
  const version = data.standingsVersion;
  useEffect(() => {
    if (swapped) void refetchStandings(qc, slug, version);
    // Once per swap: later versions arrive as deltas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [swapped, qc, slug]);

  if (arena) {
    const first = standings ?? standingsCacheOf({ version: data.standingsVersion, total: data.tournament.players, rows: [] }, null).pages[0]!;
    return <LiveArenaScreen snapshot={data} me={me} standings={first} viewer={viewer} view={view} />;
  }
  return <LobbyScreen snapshot={data} me={me} participants={participants ?? EMPTY_PARTICIPANTS} viewer={viewer} />;
}
