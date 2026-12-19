// One row of the tournaments listbox (phase-12 plan §4.1 "Row content"): the mini board (Black-to-move positions
// flipped; the board's `aria-label` is the source title), the name, "Blitz 5+3 · Opera Game, Paris 1858", "24 PLAYERS ·
// LIVE · ENDS 20:00", the status pill, YOU'RE IN when registered and a lock for an invite-only tournament the viewer is
// in. A `role="option"` inside the listbox (focus stays on the listbox, `aria-activedescendant`); click selects, a
// second click (phones) opens.
import { Lock } from "lucide-react";
import type { TournamentCard } from "@repo/contracts/http/tournaments";
import type { TournamentPhase } from "@repo/domain/tournaments/phase";
import { rowMeta, TOURNAMENT_COPY as C } from "../copy";
import { PositionBoard } from "./PositionCard";
import { TournamentPill } from "./TournamentPill";

export type TournamentRowProps = {
  id: string;
  card: TournamentCard;
  phase: TournamentPhase;
  registered: boolean;
  selected: boolean;
  /** "Live · ends 20:00", "Today 19:00", "Finished 25 Oct". */
  when: string;
  onSelect: () => void;
};

export function TournamentRow({ id, card, phase, registered, selected, when, onSelect }: TournamentRowProps) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      className="tn-trow"
      onClick={onSelect}
      data-testid="tournament-row"
      data-slug={card.slug}
      data-phase={phase}
    >
      <PositionBoard position={card.source} size={56} className="tn-trow__board" />
      <span className="tn-trow__txt">
        <span className="tn-clamp" style={{ fontWeight: 500 }}>
          {card.name}
        </span>
        <span className="tn-clamp tn-soft tn-small">
          {card.clock.label} · <span className="tn-desk">{card.source.label}</span>
          <span className="tn-phone">{when}</span>
        </span>
        <span className="tn-meta">{rowMeta(card.players, phase === "live" || phase === "finishing" ? `LIVE · ${when.replace(/^Live · /, "")}` : when)}</span>
      </span>
      <span className="tn-trow__end">
        <TournamentPill phase={phase} />
        {registered && phase !== "finished" ? (
          <span className="tn-in" data-testid="row-registered">
            {card.visibility === "invite" ? <Lock size={11} aria-label="Invite only" /> : null}
            {C.youreIn}
          </span>
        ) : null}
      </span>
    </div>
  );
}
