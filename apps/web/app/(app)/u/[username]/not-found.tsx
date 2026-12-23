// `/@{username}` with no such player (phase-10 plan §4.2 `not_found`): HTTP 404 with the search and up to 5
// suggestions from PLY-8 (a signed-in viewer: users who blocked them are left out).
import { PlayerNotFound } from "@/features/profile/PlayerNotFound";
import type { Metadata } from "next";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { robots: null };

export default function PlayerNotFoundPage() {
  return <PlayerNotFound scope="member" />;
}
