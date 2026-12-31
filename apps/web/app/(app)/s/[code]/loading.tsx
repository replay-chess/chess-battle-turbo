// `/s/<code>` loading (phase-09 plan §4.7 `loading`; DR/V3PositionShare `loading`): the stage with a board skeleton,
// skeleton bars and the card skeleton (eyebrow, title, note), in the app shell or the page's own marketing frame. The
// layout has already decided 404 / redirect, so nothing is thrown after this streams (P2 FIX-A rule).
import { BoardStage } from "@/components/layout/BoardStage";
import { Skeleton, SkeletonBoard, SkeletonPlayerBar, SkeletonRegion } from "@/components/ui/skeleton";
import { Frame } from "@/features/play/share/SharedPositionScreen";

export default function SharedPositionLoading() {
  return (
    <Frame code={null} signedIn={false}>
      <SkeletonRegion label="Loading the shared position…" className="grid min-h-0 [grid-template:minmax(0,1fr)/minmax(0,1fr)]">
        <div data-rc-pshare="" style={{ display: "contents" }} data-testid="shared-position" data-state="loading">
          <BoardStage
            label="Board"
            asideWidth="hub"
            top={<SkeletonPlayerBar className="h-full min-h-0 w-full" />}
            bottom={<SkeletonPlayerBar className="h-full min-h-0 w-full" />}
            board={<SkeletonBoard className="size-full" />}
            aside={
              <div className="sp-side">
                <div className="sp-scroll" aria-hidden="true">
                  <div className="flex flex-col gap-2.5">
                    <Skeleton className="h-2.5 w-2/5" />
                    <Skeleton className="h-10" />
                    <Skeleton className="h-12" />
                  </div>
                </div>
              </div>
            }
          />
        </div>
      </SkeletonRegion>
    </Frame>
  );
}
