// `/@{username}` logged out with no such player (phase-10 plan §4.2-§4.3 `not_found`): HTTP 404 with the search and up
// to 5 suggestions from PLY-6 (public search, no session). The marketing shell has no query client of its own, so the
// screen brings P8's page-level one (as GuestProfile does).
import { LearnQueryProvider } from "@/components/learn/LearnQueryProvider";
import { PlayerNotFound } from "@/features/profile/PlayerNotFound";
import type { Metadata } from "next";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { robots: null };

export default function GuestPlayerNotFound() {
  return (
    <LearnQueryProvider>
      <PlayerNotFound scope="public" />
    </LearnQueryProvider>
  );
}
