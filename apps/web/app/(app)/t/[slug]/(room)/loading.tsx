// `/t/[slug]` (and, re-exported by join/loading.tsx, its join page) while the server renders (phase-12 plan §4.5
// "Loading", §4.2 `loading`: a card skeleton). In the `(room)` route group so it wraps the room page only, never the
// nested join and results segments (app/loading-boundaries.test.ts). The layout's gate has already run (flag, status
// redirects), so this only ever shows on the way to a tournament screen: a lock-mode page with the header and the two
// panels as ghosts (9 ghost rows on the right). The results page has none: it can still redirect on a client
// navigation, which must not follow a streamed skeleton (P2 FIX-A).
import { Skeleton } from "@/components/ui/skeleton";
import "@/features/tournaments/tournaments.css";

export default function TournamentLoading() {
  return (
    <div className="tn-page" data-rc-lock="" data-testid="tournament-loading" aria-busy="true">
      <div className="tn-wrap">
        <header className="tn-head">
          <div className="tn-head__tt">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-9 w-64" />
          </div>
        </header>
        <div className="tn-grid">
          <section className="tn-card tn-flex1" aria-label="Loading the tournament">
            <div className="flex h-full flex-col gap-4 p-5">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="aspect-square max-h-[60%] w-auto self-center" />
            </div>
          </section>
          <section className="tn-card tn-list tn-flex1" aria-hidden="true">
            {Array.from({ length: 9 }, (_, i) => (
              <div key={i} className="tn-sk">
                <Skeleton className="size-8" />
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-3 w-10" />
              </div>
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}
