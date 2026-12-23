"use client";

// The "Coach review" teaser of a legend practice result card (phase-08 plan S3 teaser copy, §7.3 PLAY-4; boards
// V3TryGameKT `tzHead`/`tzBody`): from `complete`'s `legend.teaserKey` once the server accepted the end of the game.
//   found       "You found 24.Rxd4, the move Kasparov played."
//   different   "You played 24.Qc1. Kasparov played 24.Rxd4 here."
//   other_side  "You played the other side this time."
//   graded      "The coach has graded every move of this game."
// Before `complete` answers (about 300 ms) a one-line skeleton; while the result waits in P2's offline queue,
// "Saved offline · the coach will review it when you're back online" (`saved_offline`). A reload of a finished game
// reads the reveal from the snapshot (`legend.reveal`, finished games only; fix-r14b item 10). No move of the
// member's, or a game too short to review: teaser-copy.ts (2026-12-04 staging, minor 4).
// The spoiler rule (§11): nothing here exists before the game ended; the reveal comes only from PLAY-4.

import { useSyncExternalStore } from "react";
import type { LegendBlock, LegendCompleteExtra } from "@repo/contracts/http/games";
import { splitMoves } from "@repo/game-core/rules/chess";
import { useGame } from "@/features/game/screen/GameContext";
import { useLegendReveal } from "./legend-slots";
import { teaserCopy } from "./teaser-copy";

/** ", just like Morphy" when the member mated at the move the legend game ended in mate (§8.5). */
export function justLike(extra: Pick<LegendCompleteExtra, "legendMateMove"> | null, mateMoveNo: number | null, heroName: string): string | null {
  return extra?.legendMateMove != null && mateMoveNo != null && extra.legendMateMove === mateMoveNo ? `Checkmate · move ${mateMoveNo}, just like ${heroName}` : null;
}

function subscribeOnline(fn: () => void) {
  window.addEventListener("online", fn);
  window.addEventListener("offline", fn);
  return () => {
    window.removeEventListener("online", fn);
    window.removeEventListener("offline", fn);
  };
}

export function LegendTeaser({ legend }: { legend: LegendBlock }) {
  const ref = useGame((g) => g.state.ref);
  const result = useGame((g) => g.state.result);
  const me = useGame((g) => g.state.you.color ?? "w");
  const winner = result?.winner ?? null;
  const memberMoves = useGame((g) => {
    const first = g.state.startFen.trim().split(/\s+/)[1] === "b" ? "b" : "w";
    return splitMoves(g.state.moves).filter((_, i) => (i % 2 === 0) === (first === me)).length;
  });
  const plies = useGame((g) => splitMoves(g.state.moves).length);
  // fix-r14b item 10: `complete`'s answer in this page, else the finished game's own reveal from the snapshot (a reload).
  const reveal = useLegendReveal(ref) ?? legend.reveal ?? null;
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  if (!result || result.method === "aborted") return null;

  const mated = result.method === "checkmate" && winner === me ? Math.floor((result.ply - 1) / 2) + 1 : null;
  const like = justLike(reveal, mated, legend.heroName);
  const { head, body } = teaserCopy({ reveal, memberMoves, plies, heroName: legend.heroName, online });

  return (
    <div
      role="group"
      aria-labelledby="legend-tz-h"
      data-testid="legend-teaser"
      data-teaser={reveal?.teaserKey ?? (!online ? "saved_offline" : "pending")}
      style={{ display: "flex", flexDirection: "column", gap: 4, padding: "10px 12px", border: "1px solid var(--cb-border)", background: "var(--cb-bg)" }}
    >
      <span id="legend-tz-h" className="g-lbl">
        Coach review
      </span>
      {head ? (
        <span style={{ fontSize: "0.9375rem", fontWeight: 500, lineHeight: 1.35 }} data-testid="legend-teaser-head">
          {head}
        </span>
      ) : (
        <span aria-hidden="true" className="animate-pulse" style={{ display: "block", height: 18, width: "80%", background: "var(--cb-fill)" }} data-testid="legend-teaser-skeleton" />
      )}
      {like ? (
        <span className="g-body" data-testid="legend-just-like">
          {like}
        </span>
      ) : null}
      <span className="g-body" data-testid="legend-teaser-body">
        {body}
      </span>
    </div>
  );
}
