// "Your result" (phase-12 plan §4.8 states `default` | `no_games`; watchers get nothing): "3rd of 31", "14 PTS · 6 GAMES
// · 4W 1D 1L · BLITZ +11", the best-game and coach line (or "Coach notes arrive when your reviews finish." while
// analyses are pending), [Review My Games →] → `/games?tournament={slug}` (prefetched on hover) and [Next Tournament].
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { MyResults } from "@repo/contracts/http/tournaments";
import { buttonVariants } from "@/components/ui/button";
import { bestGameLine, resultHeadline, resultStatsLine, TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";
import { trackTournament } from "../telemetry";

/**
 * The best-game and coach line: pending reviews say so; finished ones count the coach's moments; no line at all when
 * there is neither a best game nor a reviewed game (a game too short to analyse; verify-1-cycle-2 UI 6).
 */
export function coachLineOf(me: Pick<MyResults, "bestGame" | "coachMoments" | "pendingAnalyses" | "games">): string {
  const best = me.bestGame ? { headline: me.bestGame.headline, opponent: me.bestGame.opponent.displayName } : null;
  return me.pendingAnalyses > 0 ? [bestGameLine(best, null, me.games), C.pendingCoach].filter(Boolean).join(" ") : bestGameLine(best, me.coachMoments, me.games);
}

export function ResultSummary({ me, slug, pool, onWarmGames }: { me: MyResults; slug: string; pool: string; onWarmGames?: () => void }) {
  const coachLine = coachLineOf(me);
  return (
    <section className="tn-card tn-section" aria-labelledby="tn-me-h" data-testid="result-summary" data-state={me.played ? "default" : "no_games"}>
      <h2 id="tn-me-h" className="tn-lbl">
        {H.yourResult}
      </h2>
      {me.played ? (
        <>
          <div className="tn-row-gap" style={{ alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
            <span className="tn-h2" style={{ fontSize: "2.25rem" }}>
              {resultHeadline(me.rank, me.of)}
            </span>
            <span className="tn-mono tn-soft" style={{ fontSize: "0.8125rem" }} data-testid="result-stats">
              {resultStatsLine(me, pool)}
            </span>
          </div>
          {coachLine ? (
            <p className="tn-p tn-soft tn-short-hide tn-res-coach" data-testid="result-coach">
              {coachLine}
            </p>
          ) : null}
          <div className="tn-actions tn-res-actions" style={{ gap: 8 }}>
            <Link className={buttonVariants({ variant: "primary" })} href={`/games?tournament=${encodeURIComponent(slug)}`} onPointerEnter={onWarmGames} onClick={() => trackTournament("tournament_review_games_clicked", {})} data-testid="review-my-games">
              {B.reviewMyGames}
              <ArrowRight aria-hidden="true" />
            </Link>
            <Link className={buttonVariants({ variant: "secondary" })} href="/tournaments?tab=upcoming">
              {B.nextTournament}
            </Link>
          </div>
        </>
      ) : (
        <>
          <p className="tn-p">{C.noGames}</p>
          <Link className={`${buttonVariants({ variant: "primary" })} self-start`} href="/tournaments?tab=upcoming" onClick={() => trackTournament("tournament_next_clicked", {})} data-testid="find-next">
            {B.findNextTournament}
          </Link>
        </>
      )}
    </section>
  );
}
