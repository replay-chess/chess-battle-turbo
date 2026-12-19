// `/tournament/<ref>`: the pre-P12 tournament room (phase-12 plan §4.0 redirects table; interface check D-A). A flag switch
// inside the existing page file, never a route handler at this URL:
//   - `tournaments-v3` on: 307 to `/t/<slug>` (the row's slug; an unknown ref → `/tournaments`). A legacy row that B7
//     has not given a slug yet keeps today's page.
//   - off: today's page (LegacyTournamentPage.tsx, moved unchanged beside this file), after the member gate the
//     middleware used to apply (the P12 route classes make the URL public at the edge; D-P12-11).
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { legacyTournamentTitle } from "./title";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { getViewer } from "@/lib/auth/viewer";
import { legacyRoomTarget } from "@/features/tournaments/legacy/redirect.server";
import { tournamentsV3For } from "@/features/tournaments/pages.server";
import LegacyTournamentPage from "./LegacyTournamentPage";

export const dynamic = "force-dynamic";

type Params = Promise<{ tournamentReferenceId: string }>;

/**
 * fix-r13 item 4e (staging 6707e9a3: the legacy tournament page's tab read the generic site title): the tournament's
 * name, not indexed.
 */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { tournamentReferenceId: ref } = await params;
  const row = await prisma.tournament
    .findUnique({ where: { referenceId: decodeURIComponent(ref) }, select: { name: true } })
    .catch(() => null);
  return { title: legacyTournamentTitle(row?.name), robots: { index: false, follow: false } };
}

export default async function TournamentPage({ params }: { params: Params }) {
  const { tournamentReferenceId: ref } = await params;
  if (await tournamentsV3For(await getViewer())) {
    const target = await legacyRoomTarget(decodeURIComponent(ref));
    if (target.kind === "redirect") redirect(target.to);
  }
  await requireMemberPage({ returnTo: `/tournament/${ref}` });
  return <LegacyTournamentPage params={params} />;
}
