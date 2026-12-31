// The hub's `loading` state (phase-09 plan §4.1 "States"; board V3PlayHub `loading`): `/play/loading.tsx` while the RSC
// payload streams, and the demo route's `state=loading`. The board slot shows the start position; the aside the
// skeleton blocks (40, 120, 84 px); the CTA is hidden. Server component: no hooks, no client JavaScript.
// Its test id is `play-hub-skeleton`, not the hub's `play-hub`: while /play streams both are in the document, and one
// id for two elements made `getByTestId("play-hub")` ambiguous (verify-1 tests F2, play-friend-hint.spec).
import { BoardStage } from "@/components/layout/BoardStage";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { HUB_TITLE } from "./hub-copy";
import { START_FEN } from "./hub-state";
import { HubBoard } from "./HubPreview";
import "./hub.css";

const Bar = () => (
  <div className="hub-bar" aria-hidden="true">
    <span className="hub-bar__av" />
    <span className="hub-bar__nm" />
  </div>
);

export function HubSkeleton() {
  return (
    <div className="hub-root" data-rc-hub="" data-testid="play-hub-skeleton" data-state="loading">
      <BoardStage
        label="Board"
        asideWidth="hub"
        top={<Bar />}
        bottom={<Bar />}
        board={<HubBoard fen={START_FEN} label="Start position. Preview." orientation="w" />}
        aside={
          <div className="hub-side">
            <div className="hub-scroll">
              <h1 className="hub-h1">{HUB_TITLE}</h1>
              <SkeletonRegion className="hub-sk" label="Loading the game options…">
                <Skeleton className="block h-10 w-full" />
                <Skeleton className="block h-[120px] w-full" />
                <Skeleton className="block h-[84px] w-full" />
              </SkeletonRegion>
            </div>
          </div>
        }
      />
    </div>
  );
}
