// S1 `loading` (phase-08 plan S1, `V3TryCatalogue` `loading`): only on a client navigation into the route, before the
// RSC payload arrives (the page itself is static). A board skeleton, the selected card's skeleton with the CTA
// `aria-disabled`, five skeleton rows and the count "…".
// In the `(catalogue)` route group (URL unchanged) so this loading boundary wraps only this page: a `loading.tsx` one
// level up would put `[slug]` inside a Suspense boundary, its response would start streaming before `notFound()` or
// the cuid redirect ran, and those would answer 200 instead of 404 / 307 (plan S2/S6, D8-5).
// The title is a <p>, not an <h1>: a static page's prerendered HTML carries this fallback next to the page, and the
// page has its own h1 (phase-08 plan §11 SEO hygiene: one h1 per page).
import { BoardStage } from "@/components/layout/BoardStage";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { LearnBoardFrame } from "../../../_lib/LearnFrame";

export default function LegendPositionsLoading() {
  return (
    <LearnBoardFrame signedInCta="home">
      <BoardStage
        label="Featured position"
        asideWidth="hub"
        top={<Skeleton className="h-3 w-40" />}
        board={<Skeleton role="img" aria-hidden={false} aria-label="Loading position" className="aspect-square w-full" data-testid="positions-loading-board" />}
        aside={
          <SkeletonRegion label="Loading legend positions" className="flex h-full flex-col gap-3.5 tabbar:px-4 tabbar:pt-2">
            <p className="m-0 font-serif text-[2.25rem]/none font-normal tracking-[-0.01em] tabbar:text-[1.75rem]">Legend Positions</p>
            <div className="flex shrink-0 flex-col gap-2.5 border border-cb-border bg-cb-surface p-4">
              <Skeleton className="h-[22px] w-3/5" />
              <Skeleton className="h-3.5 w-full" />
              <span data-rc-side-only="">
                <Button size="md" aria-disabled="true" tabIndex={-1} className="w-[220px]" data-testid="positions-loading-cta">
                  Play vs Bot
                </Button>
              </span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col border border-cb-border bg-cb-surface">
              <div className="flex items-center justify-between border-b border-cb-border px-3.5 py-2.5">
                <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Featured positions</span>
                <span className="font-mono text-xs text-cb-text-soft">…</span>
              </div>
              {Array.from({ length: 5 }, (_, i) => (
                <span key={i} aria-hidden="true" className="grid grid-cols-[56px_minmax(0,1fr)] gap-3.5 border-b border-cb-border px-3.5 py-2.5">
                  <Skeleton className="size-14" />
                  <span className="flex flex-col justify-center gap-1.5">
                    <Skeleton className="h-3 w-1/2" />
                    <Skeleton className="h-2.5 w-[70%]" />
                  </span>
                </span>
              ))}
            </div>
          </SkeletonRegion>
        }
      />
    </LearnBoardFrame>
  );
}
