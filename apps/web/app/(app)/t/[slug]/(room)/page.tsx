// `/t/[slug]` (phase-12 plan §4.3-4.5, §5.4; boards V4TournamentLobby, V4TournamentLive and its four device boards). The
// status router (§4.0): upcoming / lobby → the lobby, live / finishing → the live arena (both in TournamentRoomScreen,
// which swaps them in place when `tournament:started` arrives), finished → its results, cancelled → the list. The
// layout already answered those redirects and the flag-off / unknown-slug 404s on a hard load; this page repeats them
// for client navigations inside the segment (same request-cached reads).
//
// First paint (RSC, no client fetch): the snapshot (cached TOU-2, its `topBoardHint` so the top board is never blank),
// TOU-7 for a signed-in viewer, and page 1 of the participants (lobby) or the standings (arena). Signed-in viewers get a
// socket token minted in this render; the room hook (`tournament:watch`) and the user-room events take it from there.
// Signed-out visitors read the snapshot with focus refetches (no socket, §5.4). Lobby and arena are noindex (§11.2).
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { TOURNAMENT_PARTICIPANTS_PAGE_MAX, TOURNAMENT_STANDINGS_PAGE_MAX } from "@repo/contracts/http/tournaments.plain";
import { serverBuildId } from "@/lib/api/context";
import { requestNow } from "@/lib/api/now";
import { getViewer } from "@/lib/auth/viewer";
import { arenaAccessFor, getMyTournamentState, getParticipants, getStandings, getTournamentSnapshot } from "@/lib/data/tournaments";
import { TournamentInviteOnly } from "@/features/tournaments/TournamentInviteOnly";
import { RealtimeBoot } from "@/lib/realtime/RealtimeBoot";
import { createMetadata } from "@/lib/seo";
import { roomRedirect, tournamentSocketToken, tournamentsV3For, tournamentViewerOf } from "@/features/tournaments/pages.server";
import { TournamentRoomScreen } from "@/features/tournaments/screens/TournamentRoomScreen";
import type { StandingsPage } from "@/features/tournaments/standings";

export const dynamic = "force-dynamic";

type Params = Promise<{ slug: string }>;
type SearchParams = Record<string, string | string[] | undefined>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const slug = decodeURIComponent((await params).slug);
  const loaded = (await tournamentsV3For(await getViewer())) ? await getTournamentSnapshot(slug, await requestNow()) : null;
  // fix-r16 item 1: an invite-only arena's name is not in the tab title of a page that shows nothing of it.
  const snapshot = loaded && loaded.tournament.visibility === "invite" ? null : loaded;
  return createMetadata({
    title: snapshot ? snapshot.tournament.name : "Tournament",
    description: snapshot ? `${snapshot.tournament.name}: an arena tournament on ReplayChess.` : "An arena tournament on ReplayChess.",
    path: `/t/${slug}`,
    noIndex: true,
  });
}

export default async function TournamentRoomPage({ params, searchParams }: { params: Params; searchParams: Promise<SearchParams> }) {
  const slug = decodeURIComponent((await params).slug);
  const viewer = await getViewer();
  if (!(await tournamentsV3For(viewer))) notFound();
  const now = await requestNow();
  const snapshot = await getTournamentSnapshot(slug, now);
  if (!snapshot) notFound();
  // fix-r16 item 1: invite-only arenas only for participants, admins and holders of the code (access.ts).
  const sp = await searchParams;
  const access = await arenaAccessFor(slug, snapshot, viewer, typeof sp.c === "string" ? sp.c : null);
  if (!access.allowed) return <TournamentInviteOnly />;
  const phase = snapshot.tournament.phase;
  const target = roomRedirect(slug, phase);
  if (target) redirect(target);

  const arena = phase === "live" || phase === "finishing";
  const [me, tv, participants, standings, token] = await Promise.all([
    viewer ? getMyTournamentState(viewer, slug) : Promise.resolve(null),
    tournamentViewerOf(viewer),
    arena ? Promise.resolve(null) : getParticipants(slug, null, TOURNAMENT_PARTICIPANTS_PAGE_MAX, null),
    arena ? getStandings(slug, 0, TOURNAMENT_STANDINGS_PAGE_MAX, null) : Promise.resolve(null),
    tournamentSocketToken(viewer),
  ]);
  const first: StandingsPage | null = standings
    ? { ...standings.data, nextAfter: standings.nextCursor === null ? null : Number(standings.nextCursor) }
    : null;
  const view = sp.view === "board" ? "board" : "standings";

  return (
    <>
      {viewer ? <RealtimeBoot token={token} buildId={serverBuildId()} /> : null}
      <TournamentRoomScreen snapshot={snapshot} me={me} participants={participants} standings={first} viewer={tv} view={view} accessCode={access.accessCode} />
    </>
  );
}
