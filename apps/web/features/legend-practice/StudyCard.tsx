"use client";

// The legend study card (phase-08 plan S3 `study` / `study_last5`, D8-8; board V3TryGame `study`): P2's study ring and
// countdown ("Study the position", red and larger under 5 s), the position card ("Kasparov vs Topalov · Wijk aan Zee ·
// 1999 · after 23…Qd6"), who the member plays, "Moves are locked. Draw arrows with right-drag to plan…", and "I'm
// Ready" (P2's live copy "Start When Both Are" does not apply: the engine is always ready). The local runner ends the
// study on Ready or at the timeout (GC/local/runner.ts).

import type { LegendBlock } from "@repo/contracts/http/games";
import { STUDY_SECONDS_NON_INITIAL } from "@repo/game-core/constants";
import { useCountdown } from "@/features/game/clock/useCountdown";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { ZONE } from "@/features/game/copy";
import { COARSE_MQ } from "@/lib/layout/media-queries";
import { useController, useGame, useView } from "@/features/game/screen/GameContext";
import { Ring } from "@/features/game/screen/Ring";

const SIDE = { w: "White", b: "Black" } as const;
export const STUDY_READY_LABEL = "I'm Ready";

/** "You play Kasparov · White to move" (or the other side, the engine moving first). */
export function studyLine(legend: Pick<LegendBlock, "heroName" | "opponentName">, me: "w" | "b", heroSide: "w" | "b", toMove: "w" | "b"): string {
  const who = me === heroSide ? legend.heroName : legend.opponentName;
  return `You play ${who} · ${SIDE[toMove]} to move`;
}

export function StudyCard({ legend }: { legend: LegendBlock }) {
  const controller = useController();
  const view = useView();
  const study = useGame((g) => g.state.study);
  const serverNow = useGame((g) => g.state.serverNow);
  const card = useGame((g) => g.state.position);
  const me = useGame((g) => g.state.you.color ?? "w");
  const toMove = useGame((g) => g.state.turn);
  const cd = useCountdown(study?.endsAt ?? null, controller.serverNow, STUDY_SECONDS_NON_INITIAL * 1000, serverNow);
  const last5 = view.modifiers.has("study_last5") || cd.ms <= 5_000;
  const heroSide = card?.legendSide ?? me;
  // fix-r5 F12: no right-drag on a touch screen.
  const touch = useMediaQuery(COARSE_MQ);
  return (
    <div className="g-zone g-study" data-variant="soft" data-testid="legend-study-card">
      <div className="g-zone__row">
        <Ring size={52} progress={cd.progress} />
        <div className="g-zone__col">
          <span className="g-lbl">{ZONE.studyLabel}</span>
          <span className={`g-mono${last5 ? " g-big5" : ""}`} role="timer" aria-live="off" style={{ fontSize: "1.75rem", fontWeight: 500, lineHeight: 1.1 }} data-testid="study-countdown">
            {cd.text}
          </span>
        </div>
      </div>
      {card ? (
        <div className="g-short-hide" style={{ display: "flex", flexDirection: "column", gap: 2, paddingTop: 8, borderTop: "1px solid var(--cb-border)" }}>
          <span style={{ fontWeight: 500 }}>{card.name}</span>
          <span className="g-body">{[card.event, card.year, card.afterLabel].filter((x) => x !== null && x !== "").join(" · ")}</span>
        </div>
      ) : null}
      <p className="g-body" data-testid="legend-study-line">
        {studyLine(legend, me, heroSide, toMove)}. {ZONE.legendStudyPlan(touch)}
      </p>
      <button type="button" className="g-btn-t" onClick={() => controller.ready()} data-testid="study-ready">
        {STUDY_READY_LABEL}
      </button>
    </div>
  );
}
