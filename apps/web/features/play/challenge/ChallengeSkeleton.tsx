// The challenge pages' route skeleton (phase-09 plan §4.5 `loading`, board V3ChallengeAccept loading): the same stage
// with skeleton bars, a start-position board (the real FEN is not known before the read) and the aside's three
// skeleton rows. Server-safe, CSS only.
import { Skeleton, SkeletonBoard, SkeletonPlayerBar } from "@/components/ui/skeleton";
import { BoardStage } from "@/components/layout/BoardStage";
import "./challenge.css";

export function ChallengeSkeleton({ label }: { label: string }) {
  return (
    <div className="ch-root" data-rc-challenge="" aria-busy="true" aria-label={label} data-testid="challenge-loading" data-state="loading">
      <BoardStage
        label="Board"
        asideWidth="hub"
        top={<SkeletonPlayerBar className="w-full" />}
        bottom={<SkeletonPlayerBar className="w-full" />}
        board={<SkeletonBoard className="size-full" />}
        aside={
          <div className="ch-side">
            <div className="ch-scroll">
              <div className="flex flex-col gap-2.5">
                <Skeleton className="h-2.5 w-[40%]" />
                <Skeleton className="h-10 w-[90%]" />
                <Skeleton className="h-[60px] w-full" />
              </div>
            </div>
            <div className="ch-foot" aria-hidden="true">
              <Skeleton className="h-[52px] w-full" />
            </div>
          </div>
        }
      />
    </div>
  );
}
