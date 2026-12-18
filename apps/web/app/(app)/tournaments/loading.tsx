"use client";
// `/tournaments` while the server renders (phase-12 plan §4.1 `loading`: 9 ghost rows in an `aria-busy` list). With
// `tournaments-v3` off (D-A) the legacy page's own spinner, so the flag-off page looks as it always did. The flag comes
// from the viewer payload (`qk.me()`); a signed-out visitor has none and gets the spinner for the few ms the list's
// cached DAL takes.
import { Skeleton } from "@/components/ui/skeleton";
import { useFlag } from "@/lib/flags/client";
import { LegacyTournamentsSpinner } from "@/features/tournaments/legacy/LegacyTournamentsLoader";
import "@/features/tournaments/tournaments.css";

export default function TournamentsLoading() {
  const v3 = useFlag("tournaments-v3");
  if (!v3) return <LegacyTournamentsSpinner />;
  return (
    <div className="tn-page" data-rc-lock="" data-testid="tournaments-loading-route" aria-busy="true">
      <div className="tn-wrap">
        <header className="tn-head">
          <div className="tn-head__tt">
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-9 w-56" />
          </div>
        </header>
        <div className="tn-grid">
          <section className="tn-card tn-list tn-flex1" aria-label="Loading tournaments">
            {Array.from({ length: 9 }, (_, i) => (
              <div key={i} className="tn-sk" aria-hidden="true">
                <Skeleton className="size-14" />
                <span className="flex flex-col gap-2">
                  <Skeleton className="h-3 w-1/2" />
                  <Skeleton className="h-2.5 w-[70%]" />
                </span>
                <Skeleton className="h-5 w-15" />
              </div>
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}
