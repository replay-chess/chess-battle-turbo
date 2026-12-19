// The podium (phase-12 plan §4.8 "Accessibility"): a list with one `aria-label` per place ("1st, vera_b, 21 points"),
// DOM order 1-2-3 and visual order 2-1-3 (CSS `order`). Ties never share a rank (D12-13).
import type { StandingRow } from "@repo/contracts/http/tournaments";
import { Avatar } from "@/components/ui/avatar";
import { ordinal, podiumLabel, TOURNAMENT_HEADINGS as H } from "../copy";

export function Podium({ podium }: { podium: StandingRow[] }) {
  return (
    <section className="tn-card tn-section" aria-labelledby="tn-pd-h" data-testid="podium">
      <h2 id="tn-pd-h" className="tn-lbl tn-pod__h">
        {H.podium}
      </h2>
      <ol className="tn-pod">
        {podium.slice(0, 3).map((r) => (
          <li key={r.rank} data-place={r.rank} aria-label={podiumLabel(r.rank, r.player.displayName, r.score)}>
            <Avatar name={r.player.displayName} src={r.player.avatarUrl} size={56} seed={r.player.ref ?? r.player.displayName} className={r.rank === 1 ? "tn-pod__av" : "tn-pod__av size-12 text-xl"} />
            <span className="tn-clamp" style={{ fontWeight: 500, maxWidth: "100%" }}>
              {r.player.displayName}
            </span>
            <span className="tn-mono tn-soft" style={{ fontSize: "0.75rem" }}>
              {/* The place in words where the steps are hidden (a short phone; verify-1-cycle-2 UI 10). */}
              <span className="tn-pod__place" aria-hidden="true">
                {ordinal(r.rank)} ·{" "}
              </span>
              {r.score} PTS
            </span>
            <span className="tn-pod__st" aria-hidden="true">
              {r.rank}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
