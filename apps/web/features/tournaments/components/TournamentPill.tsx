// The status pill of a tournament row, the aside and the lobby (phase-12 plan §4.1 "Row content": LIVE good with the
// live dot, LOBBY warn, UPCOMING and FINISHED neutral). The pill carries its text, so colour is never the only signal.
import type { TournamentPhase } from "@repo/domain/tournaments/phase";
import { PHASE_PILL } from "../copy";

export function TournamentPill({ phase, className }: { phase: TournamentPhase; className?: string }) {
  const p = PHASE_PILL[phase];
  return (
    <span className={className ? `tn-pill ${className}` : "tn-pill"} data-tone={p.tone} data-testid="tournament-pill" data-phase={phase}>
      {phase === "live" || phase === "finishing" ? <span className="tn-ldot" aria-hidden="true" /> : null}
      {p.text}
    </span>
  );
}
