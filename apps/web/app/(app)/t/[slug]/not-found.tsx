// `notFound()` from a `/t/[slug]` page (phase-12 plan §4.5: "snapshot 404 → not-found.tsx", "This tournament doesn't
// exist"): a slug that never existed or a tournament cancelled more than a day ago. Rendered inside the segment's layout,
// so it already has the viewer's chrome. The gate's own 404s (flag off, unknown slug on a hard load) are ../not-found.tsx.
import type { Metadata } from "next";
import { TournamentNotFound, TOURNAMENT_NOT_FOUND } from "@/features/tournaments/TournamentNotFound";

export const metadata: Metadata = { title: TOURNAMENT_NOT_FOUND.h1, robots: { index: false, follow: false } };

export default function TournamentSlugNotFound() {
  return <TournamentNotFound />;
}
