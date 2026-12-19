// The 2× streak badge (phase-12 plan §4.4 "Standings"): a player who won the last two games scores double on the next
// win. The text is the badge; the title and the accessible name explain it.
import { TOURNAMENT_COPY } from "../copy";

export function FireBadge() {
  return (
    <span className="tn-fire" title={TOURNAMENT_COPY.fireTitle} role="img" aria-label={TOURNAMENT_COPY.fireTitle} data-testid="fire-badge">
      {TOURNAMENT_COPY.fireBadge}
    </span>
  );
}
