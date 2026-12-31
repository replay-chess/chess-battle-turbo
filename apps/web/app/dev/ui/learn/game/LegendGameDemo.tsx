"use client";

// The /dev/ui/learn/game client root (phase-08 plan §12.3 demo routes, S3/S4): P2's demo controller (the real server
// machine and client reducer over the Opera Game line, features/game/demo) under the real legend practice parts
// (header, strip, study card, in-game actions, the teaser and the result actions) for a legend block the server
// built from the positions volume. The same GameView the live page renders through BotGameScreen.

import { useEffect, useState } from "react";
import type { LegendBlock, LegendCompleteExtra } from "@repo/contracts/http/games";
import { GameView } from "@/features/game/screen/GameView";
import { createDemoController } from "@/features/game/demo/controller";
import { buildDemoFixture, type DemoVariant } from "@/features/game/demo/fixtures";
import { legendResultSlots, legendRevealStore, legendViewExtras } from "@/features/legend-practice/legend-slots";
import { p2StateOf, type GameDemoState } from "../learn-demo";

export type LegendGameDemoProps = {
  legend: LegendBlock;
  state: GameDemoState;
  stress: boolean;
  /** PLAY-4's reveal for a finished demo game (the result card's teaser), computed by the server's `legendReveal()`. */
  reveal: LegendCompleteExtra | null;
};

export function LegendGameDemo({ legend, state, stress, reveal }: LegendGameDemoProps) {
  const [{ fixture, controller }] = useState(() => {
    const p2 = p2StateOf(state);
    const f = buildDemoFixture({ state: p2.state, side: null, mode: "bot", variant: p2.variant as DemoVariant | null, stress });
    return { fixture: f, controller: createDemoController(f, { freeze: true, toasts: "hold" }) };
  });
  const ref = fixture.game.state.ref;
  // As the local controller does when `complete` answers: the teaser reads the reveal from the page's store.
  useEffect(() => {
    if (reveal) legendRevealStore.set(ref, reveal);
  }, [ref, reveal]);
  return (
    <div style={{ display: "contents" }} data-testid="learn-demo" data-demo-state={state} data-demo-derived={fixture.derived} data-demo-slug={legend.slug}>
      <GameView controller={controller} resultSlots={legendResultSlots(legend, undefined)} extras={legendViewExtras(legend)} />
    </div>
  );
}
