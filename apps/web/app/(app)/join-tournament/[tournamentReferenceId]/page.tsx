// `/join-tournament/<code>`: the pre-P12 join page and P12's short share link (`tournamentShareLinkPath`; phase-12 plan
// §4.0 redirects table; interface check D-A). A flag switch inside the existing page file, never a route handler here:
//   - `tournaments-v3` on: 307 to `/t/<slug>/join?c=<inviteCode>&i=<tag>` (the invite code first, else the legacy
//     `referenceId` of old TournamentShareModal links; `i` is kept). An unknown or malformed code renders the invite
//     card's `not_found` state in place ("This invite doesn't lead anywhere", plan §4.2; noindex). A legacy row that B7
//     has not given a slug yet keeps today's page.
//   - off: today's page (LegacyJoinTournamentPage.tsx, moved unchanged beside this file), after the member gate the
//     middleware used to apply (the P12 route classes make the URL public at the edge; D-P12-11).
import { redirect } from "next/navigation";
import { INVITER_TAG_MAX } from "@repo/contracts/http/tournaments.plain";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { getViewer } from "@/lib/auth/viewer";
import { legacyJoinTarget } from "@/features/tournaments/legacy/redirect.server";
import { tournamentsV3For, tournamentViewerOf } from "@/features/tournaments/pages.server";
import { JoinScreen } from "@/features/tournaments/screens/JoinScreen";
import LegacyJoinTournamentPage from "./LegacyJoinTournamentPage";

export const dynamic = "force-dynamic";

type Params = Promise<{ tournamentReferenceId: string }>;
type SearchParams = Record<string, string | string[] | undefined>;

export default async function JoinTournamentPage({ params, searchParams }: { params: Params; searchParams: Promise<SearchParams> }) {
  const { tournamentReferenceId: code } = await params;
  const viewer = await getViewer();
  if (await tournamentsV3For(viewer)) {
    const raw = (await searchParams).i;
    const i = Array.isArray(raw) ? raw[0] : raw;
    const target = await legacyJoinTarget(decodeURIComponent(code), i && i.length <= INVITER_TAG_MAX ? i : null);
    if (target.kind === "redirect") redirect(target.to);
    if (target.kind === "not_found") {
      return <JoinScreen slug="" code={null} tag={null} invite={null} me={null} viewer={await tournamentViewerOf(viewer)} autojoin={false} />;
    }
  }
  await requireMemberPage({ returnTo: `/join-tournament/${code}` });
  return <LegacyJoinTournamentPage params={params} />;
}
