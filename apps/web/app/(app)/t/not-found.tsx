// A 404 thrown by `/t/[slug]/layout.tsx` (the gate) lands here, in the parent segment (a layout's errors go to its
// parent; P9's `/s` pattern). With `tournaments-v3` off it is the (app) group's 404, exactly what the URL answered before
// P12 (interface check D-A); on, the tournament's own not-found in the viewer's chrome. HTTP 404, noindex.
import type { Metadata } from "next";
import { getViewer } from "@/lib/auth/viewer";
import { TournamentNotFound, TOURNAMENT_NOT_FOUND } from "@/features/tournaments/TournamentNotFound";
import { TournamentFrame, tournamentsV3For } from "@/features/tournaments/pages.server";
import { AppNotFound } from "../../_p11/app-not-found.p11-off";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { title: TOURNAMENT_NOT_FOUND.h1, robots: null };

export default async function TournamentsNotFound() {
  if (!(await tournamentsV3For(await getViewer()))) return <AppNotFound />;
  return (
    <TournamentFrame>
      <TournamentNotFound />
    </TournamentFrame>
  );
}
