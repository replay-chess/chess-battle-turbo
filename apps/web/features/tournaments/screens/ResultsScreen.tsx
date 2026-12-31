"use client";
// `/t/[slug]/results` (phase-12 plan §4.8, §5.6; board V4TournamentResults `default | no_games`, plus the watcher
// variant). Desktop: podium, "Your result", "Your games" on the left, the final standings on the right. Phones and iPad
// portrait: podium (compact), your result, then Segmented Your Games | Standings over one panel. The frozen results are
// immutable; "Your result" is refetched only when one of my games' analysis finishes (`analysis:done`, no
// `tournament:results_updated`).
import { useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import type { MyResults, ResultsData } from "@repo/contracts/http/tournaments";
import { buttonVariants } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { useTournamentUserEvents } from "@/lib/realtime/handlers/tournaments";
import { dayLabel, resultsEyebrow, TOURNAMENT_BUTTONS as B, TOURNAMENT_HEADINGS as H } from "../copy";
import type { ResultsViewState } from "../derive";
import { myResultsQuery, resultsQuery, setArenaAccessCode } from "../queries";
import { Podium } from "../components/Podium";
import { StandingsList } from "../components/StandingsList";
import type { TournamentViewer } from "./types";
import "../tournaments.css";
import { useTournamentView } from "../telemetry";
import { useLabelTimeZone } from "../useTimeZone";

// A participant's own panels ("Your result", "Your games") load on demand: the public results page (signed-out
// visitors, watchers: the CDN-cached majority) never needs them, and the route's own JS stays inside its 20 kB budget
// (plan §9.5). Still server-rendered (no layout shift); only their client code is a separate chunk.
const ResultSummary = dynamic(() => import("../components/ResultSummary").then((m) => m.ResultSummary));
const TournamentGamesList = dynamic(() => import("../components/TournamentGamesList").then((m) => m.TournamentGamesList));

export type ResultsScreenProps = {
  /** fix-r16 item 1: an invite-only arena's code for this viewer's public reads (null: public arena). */
  accessCode?: string | null;
  results: ResultsData;
  /** TOU-11m for a participant; null for a watcher or a signed-out visitor. */
  me: MyResults | null;
  viewer: TournamentViewer;
  demo?: { state: ResultsViewState };
};

export function ResultsScreen({ results: initial, me: initialMe, viewer, demo, accessCode }: ResultsScreenProps) {
  setArenaAccessCode(initial.tournament.slug, accessCode);
  const router = useRouter();
  const slug = initial.tournament.slug;
  const labelZone = useLabelTimeZone(viewer.timeZone); // fix-r16 item 4: no #418 from the zone
  const signedIn = viewer.kind !== "signed_out";
  const resultsQ = useQuery({ ...resultsQuery(slug), initialData: initial, enabled: !demo });
  const meQ = useQuery({ ...myResultsQuery(slug, signedIn && !!initialMe && !demo), initialData: initialMe ?? undefined });
  useTournamentUserEvents({ enabled: signedIn && !!initialMe && !demo, analysis: true });
  const results = demo ? initial : resultsQ.data;
  const me = demo ? (demo.state === "watcher" ? null : initialMe) : (meQ.data ?? initialMe);
  const state: ResultsViewState = demo?.state ?? (!me ? "watcher" : me.played ? "default" : "no_games");
  const [panel, setPanel] = useState<"games" | "standings">(me?.played ? "games" : "standings");
  const t = results.tournament;
  const played = !!me?.played;
  useTournamentView(demo || (signedIn && !!initialMe && !me) ? null : slug, "tournament_results_viewed", {
    placed: !!me && me.rank !== null && me.rank <= 3,
    rank: me?.rank ?? null,
    pending_analyses: Math.min(200, me?.pendingAnalyses ?? 0),
  });

  return (
    <div className="tn-page" data-rc-lock="" data-testid="results-screen" data-state={state}>
      <div className="tn-wrap" data-fill="">
        <header className="tn-head">
          <div className="tn-head__tt">
            <span className="tn-lbl">{resultsEyebrow(dayLabel(t.finishedAt, labelZone), t.clock.label)}</span>
            <h1 className="tn-h1 tn-clamp">{t.name}</h1>
          </div>
          <Link className={`${buttonVariants({ variant: "text" })} tn-desk`} href="/tournaments?tab=finished">
            <ArrowLeft aria-hidden="true" />
            {B.allTournaments}
          </Link>
        </header>
        <div className="tn-grid">
          <div className="tn-res-left">
            <Podium podium={results.podium} />
            {me ? <ResultSummary me={me} slug={slug} pool={t.clock.pool} onWarmGames={() => router.prefetch(`/games?tournament=${encodeURIComponent(slug)}`)} /> : null}
            {played ? (
              <div className="tn-pane" data-pane="board" data-hidden={panel !== "games" ? "" : undefined}>
                <TournamentGamesList rows={me!.rows} />
              </div>
            ) : null}
          </div>
          {played ? (
            <div className="tn-seg">
              <Segmented
                value={panel}
                onValueChange={setPanel}
                items={[
                  { value: "games", label: B.yourGames },
                  { value: "standings", label: B.standings },
                ]}
                aria-label={H.resultsView}
                fill
                size="touch"
                data-testid="results-segments"
              />
            </div>
          ) : null}
          <div className="tn-pane" data-pane="standings" data-hidden={played && panel !== "standings" ? "" : undefined}>
            <StandingsList rows={results.standings} total={t.players} meRef={viewer.ref} final />
          </div>
        </div>
      </div>
    </div>
  );
}
