// "Game in progress" (phase-09 plan §4.1, inv-play-a Q15; not designed): the viewer's newest live human game
// (`getLiveGameFor`, `games_open_idx`) as an info banner above the tabs with Return to Game. Server compatible.
import Link from "next/link";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { liveGameText } from "./hub-copy";

export function LiveGameBanner({ gameRef, opponentName }: { gameRef: string; opponentName: string | null }) {
  return (
    <Banner
      tone="info"
      live="polite"
      data-testid="hub-live-game"
      action={
        <Button asChild size="md" variant="secondary">
          <Link href={`/game/${encodeURIComponent(gameRef)}`} data-testid="hub-live-game-return">
            Return to Game
          </Link>
        </Button>
      }
    >
      {liveGameText(opponentName)}
    </Banner>
  );
}
