// `/t/[slug]/results` (phase-12 plan §4.8, §5.6; board V4TournamentResults `default | no_games`, plus the watcher
// variant). The public part is the frozen `finalStandings` through the cached TOU-11 DAL (`public-static`); a signed-in
// participant's own part is TOU-11m (uncached). 307 to `/t/[slug]` while not finished (the layout answers it on a hard
// load; this repeats it for client navigations). Signed-in viewers get a socket token so `analysis:done` can refresh
// "Your result" when a review finishes (§5.6, no `tournament:results_updated`). Results of public tournaments are
// indexable (§11.2; owner O12-6); an invite-only arena's are not (verify-2 security 4).
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { tournamentResultsPath } from "@repo/contracts/http/tournaments.plain";
import { serverBuildId } from "@/lib/api/context";
import { requestNow } from "@/lib/api/now";
import { getViewer } from "@/lib/auth/viewer";
import { arenaAccessFor, getMyResults, getResults, getTournamentSnapshot } from "@/lib/data/tournaments";
import { RealtimeBoot } from "@/lib/realtime/RealtimeBoot";
import { createMetadata } from "@/lib/seo";
import { resultsRedirect, tournamentSocketToken, tournamentsV3For, tournamentViewerOf } from "@/features/tournaments/pages.server";
import { resultsIndexable } from "@/features/tournaments/routing";
import { ResultsScreen } from "@/features/tournaments/screens/ResultsScreen";

export const dynamic = "force-dynamic";

type Params = Promise<{ slug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const slug = decodeURIComponent((await params).slug);
  const on = await tournamentsV3For(await getViewer());
  const [results, snapshot] = on ? await Promise.all([getResults(slug), getTournamentSnapshot(slug, await requestNow())]) : [null, null];
  // Only a public arena's results are indexable (§11.2, O12-6): an invite-only arena is unlisted (D12-8), so its
  // results page (and the winner's name in its description) stays out of search engines. fix-r17 F3: its name is never
  // in the metadata either (the metadata does not know the viewer's access).
  const finished = !!results && results !== "not_finished";
  const listed = resultsIndexable(snapshot?.tournament.visibility, finished);
  const done = listed && results && results !== "not_finished" ? results : null;
  return createMetadata({
    title: done ? `${done.tournament.name} Results` : "Tournament Results",
    description: done
      ? `Final standings of ${done.tournament.name}: ${done.tournament.players} players, won by ${done.podium[0]?.player.displayName ?? "the top scorer"}.`
      : "Final standings of an arena tournament on ReplayChess.",
    path: tournamentResultsPath(slug),
    noIndex: !listed,
  });
}

export default async function TournamentResultsPage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const slug = decodeURIComponent((await params).slug);
  const viewer = await getViewer();
  if (!(await tournamentsV3For(viewer))) notFound();
  const snapshot = await getTournamentSnapshot(slug, await requestNow());
  if (!snapshot) notFound();
  // fix-r16 item 1 (access.ts): the same rule as the room.
  const c = (await searchParams).c;
  const access = await arenaAccessFor(slug, snapshot, viewer, typeof c === "string" ? c : null);
  if (!access.allowed) notFound(); // fix-r17 F3: as an unknown slug
  const target = resultsRedirect(slug, snapshot.tournament.phase);
  if (target) redirect(target);
  const results = await getResults(slug);
  // A COMPLETED row without its frozen standings (never written by finalize; a legacy row before B7) has nothing to show.
  if (!results || results === "not_finished") notFound();

  const [mine, tv, token] = await Promise.all([viewer ? getMyResults(viewer, slug) : Promise.resolve(null), tournamentViewerOf(viewer), tournamentSocketToken(viewer)]);
  // TOU-11m answers a signed-in viewer who never joined with an empty result (`rank` null). That viewer is a watcher
  // (§4.8 watcher variant), not a participant who played no games, so the screen gets no "Your result" for them.
  const me = mine && mine.rank !== null ? mine : null;

  return (
    <>
      {viewer ? <RealtimeBoot token={token} buildId={serverBuildId()} /> : null}
      <ResultsScreen results={results} me={me} viewer={tv} accessCode={access.accessCode} />
    </>
  );
}
