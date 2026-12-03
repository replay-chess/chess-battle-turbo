// `/@{username}` with no such player (phase-10 plan §4.2 `not_found`): HTTP 404 with the search and up to 5
// suggestions from PLY-8 (a signed-in viewer: users who blocked them are left out).
import { PlayerNotFound } from "@/features/profile/PlayerNotFound";

export default function PlayerNotFoundPage() {
  return <PlayerNotFound scope="member" />;
}
