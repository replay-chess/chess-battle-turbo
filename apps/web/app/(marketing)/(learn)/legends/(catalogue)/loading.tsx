// S5 loading (client navigation into /legends before the RSC payload arrives; the page itself is static): the header
// and eight card skeletons in the catalogue grid.
// In the `(catalogue)` route group (URL unchanged) so this loading boundary wraps only this page: a `loading.tsx` one
// level up would put `[slug]` inside a Suspense boundary, its response would start streaming before `notFound()` or
// the cuid redirect ran, and those would answer 200 instead of 404 / 307 (plan S2/S6, D8-5).
// The title is a <p>, not an <h1>: a static page's prerendered HTML carries this fallback next to the page, and the
// page has its own h1 (phase-08 plan §11 SEO hygiene: one h1 per page).
import { Skeleton, SkeletonRegion } from "@/components/ui/skeleton";
import { LearnScrollFrame } from "../../_lib/LearnFrame";

export default function LegendsLoading() {
  return (
    <LearnScrollFrame sub="legends" label="Legends">
      <header className="flex flex-col gap-1.5">
        <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Learn · Chess legends</span>
        <p className="m-0 font-serif text-title font-normal">Play through the games that shaped chess</p>
      </header>
      <SkeletonRegion label="Loading legends" className="flex flex-col gap-5">
        <span className="flex gap-2.5" aria-hidden="true">
          <Skeleton className="h-12 w-full max-w-[360px]" />
          <Skeleton className="h-11 w-24" />
        </span>
        <span className="grid grid-cols-4 gap-3 max-[1240px]:grid-cols-3 tablet-portrait:grid-cols-2 tabbar:grid-cols-1" aria-hidden="true" data-testid="legends-loading">
          {Array.from({ length: 8 }, (_, i) => (
            <span key={i} className="flex min-h-[168px] flex-col gap-2.5 border border-cb-border bg-cb-surface p-4 tabbar:min-h-[72px]">
              <Skeleton shape="circle" className="size-[52px]" />
              <Skeleton className="h-5 w-3/5" />
              <Skeleton className="h-2.5 w-4/5" />
            </span>
          ))}
        </span>
      </SkeletonRegion>
    </LearnScrollFrame>
  );
}
