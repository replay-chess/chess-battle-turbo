// `/tournaments` (phase-12 plan §4.1, §5.2; boards V4Tournaments, V4TournamentsEmpty and the iPhone, Android and iPad list
// boards). A flag switch inside the existing page file (interface check D-A, P9's LegacyPlayLoader pattern):
//   - `tournaments-v3` off: today's page, moved unchanged to features/tournaments/legacy/ and loaded on demand. The P12
//     route classes make `/tournaments` public at the edge (P10's edge model, D-P12-11), so the member gate the
//     middleware used to apply runs here first (`requireMemberPage`): a flag-off visitor gets exactly today's redirects.
//   - on: public (D12-9). First paint from the server with no client fetch: page 1 of the tab (with the counts) from the
//     cached TOU-1 DAL and, signed in, TOU-13 for "YOU'RE IN" (§5.2 step 1). The default tab is `live` when anything is
//     live, else `upcoming`; `?t=<slug>` selects a row (row 0 otherwise). Time labels use the viewer's `User.timeZone`.
import type { Metadata } from "next";
import { MY_TOURNAMENT_STATUSES, MY_TOURNAMENTS_MAX, TOURNAMENT_LIST_PAGE_MAX } from "@repo/contracts/http/tournaments.plain";
import { requestNow } from "@/lib/api/now";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { getViewer } from "@/lib/auth/viewer";
import { listMyTournaments, listTournaments } from "@/lib/data/tournaments";
import { createMetadata } from "@/lib/seo";
import { LIST_TABS, type ListTab } from "@/features/tournaments/derive";
import { LegacyTournamentsLoader } from "@/features/tournaments/legacy/LegacyTournamentsLoader";
import { TournamentFrame, tournamentsV3For, tournamentViewerOf } from "@/features/tournaments/pages.server";
import type { ListPage } from "@/features/tournaments/queries";
import { TournamentsScreen } from "@/features/tournaments/screens/TournamentsScreen";

export const dynamic = "force-dynamic";

/** Flag off: no metadata of its own, as the pre-P12 client page had none (the root layout's title stays). */
export async function generateMetadata(): Promise<Metadata> {
  if (!(await tournamentsV3For(await getViewer()))) return {};
  return createMetadata({
    title: "Tournaments",
    description: "Arena chess tournaments on ReplayChess: join a live arena, play as many games as you can, climb the standings.",
    path: "/tournaments",
  });
}

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const isTab = (v: string | undefined): v is ListTab => (LIST_TABS as readonly string[]).includes(v ?? "");
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

async function pageOf(tab: ListTab, now: Date): Promise<ListPage> {
  const { data, nextCursor } = await listTournaments(tab, null, TOURNAMENT_LIST_PAGE_MAX, now);
  return { ...data, nextCursor };
}

export default async function TournamentsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const viewer = await getViewer();
  if (!(await tournamentsV3For(viewer))) {
    await requireMemberPage({ returnTo: "/tournaments" });
    return <LegacyTournamentsLoader />;
  }

  const params = await searchParams;
  const now = await requestNow();
  const asked = one(params.tab);
  const t = one(params.t);
  const [first, mine, tv] = await Promise.all([
    pageOf(isTab(asked) ? asked : "live", now),
    viewer ? listMyTournaments(viewer, MY_TOURNAMENT_STATUSES, MY_TOURNAMENTS_MAX, now) : Promise.resolve(null),
    tournamentViewerOf(viewer),
  ]);
  // §4.0: the default tab is `live` when any tournament is live, else `upcoming` (the counts come with page 1).
  const tab: ListTab = isTab(asked) ? asked : (first.counts?.live ?? first.items.length) > 0 ? "live" : "upcoming";
  const page = tab === (isTab(asked) ? asked : "live") ? first : await pageOf(tab, now);

  return (
    <TournamentFrame>
      <TournamentsScreen
        tab={tab}
        selected={t && SLUG.test(t) ? t : null}
        page={page}
        mine={mine ? { items: mine } : null}
        viewer={tv}
        serverNow={now.getTime()}
      />
    </TournamentFrame>
  );
}
