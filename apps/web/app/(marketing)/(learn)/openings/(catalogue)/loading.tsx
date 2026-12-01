// /openings loading state (P8 plan S9; shown only during a client navigation to a page that is not yet in the
// router cache: the page itself is static). The same frame as the page, the card grid as skeletons. It sits in the
// `(catalogue)` group so it wraps /openings only: around /openings/<slug> its Suspense boundary would stream the
// shell before the page ran, turning the cuid redirect (307/308) and the unknown-slug 404 into a 200 (as WP-3 does for
// /legends).
import { ViewportStage } from "@/components/layout/ViewportStage";
import { LearnSubNav } from "@/components/marketing/LearnSubNav";
import { MarketingTopNav } from "@/components/learn/LearnTopNav";
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";

export default function OpeningsLoading() {
  return (
    <ViewportStage className="tabbar:[--topbar:48px]" topbarAlways topbar={<MarketingTopNav current="learn" className="tabbar:h-12" />} banner={<LearnSubNav current="openings" />}>
      <SkeletonRegion label="Loading openings…" className="mx-auto flex w-full max-w-[1280px] flex-col gap-5 px-8 py-7 narrow:px-5 tabbar:px-4">
        <div aria-hidden="true" className="flex flex-col gap-2">
          <Skeleton className="h-3 w-40" />
          <Skeleton className="h-10 w-72" />
        </div>
        <div aria-hidden="true" className="flex flex-wrap gap-2.5">
          <Skeleton className="h-12 w-full max-w-[320px]" />
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-24" />
          ))}
        </div>
        <div aria-hidden="true" className="grid grid-cols-5 gap-3 narrow:grid-cols-3 tabbar:grid-cols-1 tablet-portrait:grid-cols-2">
          {Array.from({ length: 10 }, (_, i) => (
            <span key={i} className="flex flex-col gap-2 border border-cb-border bg-cb-surface p-3">
              <Skeleton className="aspect-square w-[min(100%,22vh)]" />
              <Skeleton className="h-3 w-3/4" />
              <Skeleton className="h-2.5 w-1/2" />
            </span>
          ))}
        </div>
      </SkeletonRegion>
    </ViewportStage>
  );
}
