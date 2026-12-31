// "Your games" (phase-12 plan §4.8): rows grid `58px minmax(0,1fr) 56px`: the result tag, "vs tal_fan_77 · Found Rxd4
// like Kasparov", the points this game scored (the server's `GamePlayer.tournamentPoints`: "+4" only on fire). Each row
// opens the review (P3). The list scrolls inside its card.
import Link from "next/link";
import type { MyResultRow } from "@repo/contracts/http/tournaments";
import { ScrollRegion } from "@/components/layout/ScrollRegion";
import { pointsLabel, TOURNAMENT_HEADINGS as H } from "../copy";

const RESULT = { win: "WIN", loss: "LOSS", draw: "DRAW" } as const;

export function TournamentGamesList({ rows, className }: { rows: MyResultRow[]; className?: string }) {
  return (
    <section className={className ? `tn-card ${className}` : "tn-card"} aria-labelledby="tn-yg-h" style={{ display: "grid", gridTemplateRows: "auto minmax(0,1fr)", minHeight: 0 }} data-testid="my-games">
      <h2 id="tn-yg-h" className="tn-lbl tn-yg-h" style={{ padding: "10px 16px", borderBottom: "1px solid var(--cb-border)" }}>
        {H.yourGames}
      </h2>
      <ScrollRegion label={`${H.yourGames} list`} className="tn-scroll">
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {rows.map((g) => (
            <li key={g.gameRef}>
              <Link className="tn-grow" href={`/review/${g.gameRef}`} prefetch={false} data-testid="my-game-row">
                <span className="tn-res" data-r={g.result}>
                  {RESULT[g.result]}
                </span>
                {/* The opponent and the coach's note on their own lines, so a phone keeps the note whole (verify-1 UI 10). */}
                <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                  <span className="tn-clamp">vs {g.opponent.displayName}</span>
                  {g.note ? <span className="tn-clamp tn-soft tn-small">{g.note}</span> : null}
                </span>
                <span className="tn-num tn-soft" style={{ textAlign: "right" }} aria-label={`${g.points} ${g.points === 1 ? "point" : "points"}`}>
                  {pointsLabel(g.points)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </ScrollRegion>
    </section>
  );
}
