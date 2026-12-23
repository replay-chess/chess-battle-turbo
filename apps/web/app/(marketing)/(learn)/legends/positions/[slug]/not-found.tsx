// S2 `not_found` (phase-08 plan S2, `V3TryPosition` `not_found`): HTTP 404. The board is dimmed and hidden from
// assistive tech (the first practice position, so the frame keeps its shape), with "Position not found" and Back to
// Positions. Static: it reads the cached positions volume only.
import Link from "next/link";
import { BoardStage } from "@/components/layout/BoardStage";
import { StaticBoard } from "@/components/board/StaticBoard";
import { Button } from "@/components/ui/button";
import { firstPracticePosition } from "../../../_lib/catalogue";
import { LearnBoardFrame } from "../../../_lib/LearnFrame";
import type { Metadata } from "next";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { robots: null };

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export default async function PositionNotFound() {
  const first = await firstPracticePosition();
  return (
    <LearnBoardFrame>
      <BoardStage
        label="Position"
        asideWidth="trainer"
        board={
          <div className="relative" aria-hidden="true" data-testid="position-missing-board">
            <StaticBoard fen={first?.fen ?? START_FEN} orientation={first?.heroSide ?? "w"} label="" />
            <span className="absolute inset-0 bg-cb-bg/70" />
          </div>
        }
        aside={
          <div className="flex h-full flex-col justify-center border border-cb-border bg-cb-surface p-5.5 tabbar:border-0 tabbar:bg-transparent tabbar:px-4">
            <div role="alert" className="flex flex-col gap-2" data-testid="position-not-found">
              <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Error</span>
              <h1 className="m-0 font-serif text-[2rem]/none font-normal tracking-[-0.01em]">Position not found</h1>
              <p className="m-0 text-cb-text-soft">This link may be old, or the position was removed. The other legend positions are still there.</p>
              <Button asChild variant="secondary" className="self-start">
                <Link href="/legends/positions">Back to Positions</Link>
              </Button>
            </div>
          </div>
        }
      />
    </LearnBoardFrame>
  );
}
