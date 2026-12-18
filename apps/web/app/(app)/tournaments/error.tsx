"use client";
// `/tournaments` threw while rendering (phase-12 plan §4.1 `error`, §5.8): with `tournaments-v3` on, the list's own
// error state in place ("Failed to fetch tournaments…" + Try Again → `reset()`, which re-renders the route). With the
// flag off (D-A) the (app) group's boundary exactly as before this file existed.
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { useFlag } from "@/lib/flags/client";
import { TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "@/features/tournaments/copy";
import { AppGroupError } from "../../_p11/app-error.p11-off";
import "@/features/tournaments/tournaments.css";

export default function TournamentsError(props: { error: Error & { digest?: string }; reset: () => void }) {
  const v3 = useFlag("tournaments-v3");
  if (!v3) return <AppGroupError {...props} />;
  return (
    <div className="tn-page" data-rc-lock="" data-testid="tournaments-screen" data-state="error">
      <div className="tn-wrap">
        <header className="tn-head">
          <div className="tn-head__tt">
            <span className="tn-lbl">{H.play}</span>
            <h1 className="tn-h1">{H.tournaments}</h1>
          </div>
        </header>
        <div style={{ padding: 20 }}>
          <Banner
            tone="bad"
            live="assertive"
            action={
              <Button variant="secondary" size="sm" onClick={() => props.reset()} data-testid="tournaments-retry">
                {B.tryAgain}
              </Button>
            }
          >
            {C.listError}
          </Banner>
        </div>
      </div>
    </div>
  );
}
