// `/play/online` route skeleton (phase-09 plan §4.2): the queue's stage with skeleton bars, a start-position board
// (the position of the day is not known before the render) and the card's skeleton rows, inside the same lock-mode
// stage, so nothing moves when the screen streams in. Server-safe, CSS only.
import { BoardStage } from "@/components/layout/BoardStage";
import { Skeleton, SkeletonBoard, SkeletonPlayerBar } from "@/components/ui/skeleton";
import "@/features/play/queue/queue.css";

export default function PlayOnlineLoading() {
  return (
    <div className="qu-root" data-rc-queue="" aria-busy="true" aria-label="Loading matchmaking" data-testid="queue-loading" data-state="loading">
      <BoardStage
        label="Board"
        asideWidth="hub"
        top={<SkeletonPlayerBar className="w-full" />}
        bottom={<SkeletonPlayerBar className="w-full" />}
        board={<SkeletonBoard className="size-full" />}
        aside={
          <div className="qu-side">
            <div className="qu-foot" aria-hidden="true">
              <Skeleton className="h-12 w-full" />
            </div>
            <div className="qu-scroll">
              <div className="flex flex-col gap-2.5">
                <Skeleton className="h-2.5 w-[40%]" />
                <Skeleton className="h-10 w-[90%]" />
                <Skeleton className="h-[60px] w-full" />
              </div>
            </div>
          </div>
        }
      />
    </div>
  );
}
