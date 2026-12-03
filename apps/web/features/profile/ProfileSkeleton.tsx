// The profile skeleton (phase-10 plan §4.1 `loading`; V3Skeletons profile variant): the header (avatar, two lines) and
// the tabs, then six skeleton rows, `aria-busy`. Route loading (`/u/[username]/loading.tsx`) and the demo route.
import "./profile.css";
import { Skeleton, SkeletonRow } from "@/components/ui/skeleton";

export function ProfileSkeleton() {
  return (
    <div className="pf-root" data-rc-lock="" aria-busy="true" data-testid="profile-loading">
      <div className="pf-head">
        <Skeleton shape="circle" className="size-18" />
        <div className="flex flex-1 flex-col gap-2 pt-2">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-3 w-72" />
        </div>
      </div>
      <div className="flex gap-6 border-b border-cb-border pb-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-4 w-20" />
        ))}
      </div>
      <div className="flex flex-col gap-2 pt-4">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <SkeletonRow key={i} />
        ))}
      </div>
    </div>
  );
}
