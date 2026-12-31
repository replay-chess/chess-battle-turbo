"use client";

// The v3 game layout for any controller (live, local, demo): BoardStage with the two player bars, the board, the
// panel (aside) and the phone control bar (footer). One viewport on every device (plan 4.2): the board and both
// bars are always on screen; only the move list and the zone scroll inside their own regions.

import { BoardStage } from "@/components/layout/BoardStage";
import type { GameController } from "../controller";
import { GameActionBar } from "./GameActions";
import { GameBoardArea } from "./GameBoardArea";
import { GameProvider, usePrefs } from "./GameContext";
import type { ResultSlots } from "./GameOverCard";
import { GamePanel } from "./GamePanel";
import { GameExtensions } from "./extensions";
import { PlaysAsContext } from "./playsAsContext";
import { PlayerBar } from "./PlayerBar";
import { useFocusRestore } from "./useFocusRestore";
import "./game.css";

/**
 * Screen parts a later phase passes for its kind of game (P8 legend practice, phase-08 S3, IC §0.16): the panel header,
 * the phone top-bar title, a row at the top of the panel, the study card, and the bot game's in-game buttons.
 */
export type GameViewExtras = {
  header?: React.ReactNode;
  topbarTitle?: React.ReactNode;
  panelTop?: React.ReactNode;
  study?: React.ReactNode;
  botActions?: (variant: "row" | "bar") => React.ReactNode;
  /** P8 (plan S3/S4 `PlayerBar`): whose part each player takes, shown as "· as Topalov" / "· as Kasparov". */
  playsAs?: { me: string; opp: string };
};

export type GameViewProps = {
  controller: GameController;
  /** Result-card slots owned by later phases (plan 2.4). */
  resultSlots?: ResultSlots;
  /** P8: legend practice parts (header, strip, study card, in-game actions). */
  extras?: GameViewExtras;
  /** Start with the board flipped (the demo route's `flip=1`). */
  initialFlipped?: boolean;
};

export function GameView({ controller, resultSlots, initialFlipped, extras }: GameViewProps) {
  return (
    <GameProvider controller={controller} initialFlipped={initialFlipped}>
      <GameLayout resultSlots={resultSlots} extras={extras} />
      <GameExtensions />
    </GameProvider>
  );
}

function GameLayout({ resultSlots, extras }: { resultSlots?: ResultSlots; extras?: GameViewExtras }) {
  const { flipped } = usePrefs();
  useFocusRestore();
  return (
    // display:contents keeps BoardStage the grid item of the locked page (it needs the definite track size);
    // data-rc-game lets game.css hide the phone tab bar for the whole screen.
    // data-rc-legend (P8): a legend practice game (game.css greys the legend's prefix moves, plan S3).
    <PlaysAsContext.Provider value={extras?.playsAs ?? null}>
    <div data-rc-game="" data-rc-legend={extras?.playsAs ? "" : undefined} style={{ display: "contents" }}>
      <BoardStage
        label="Board"
        asideWidth="game"
        top={<PlayerBar who={flipped ? "me" : "opp"} pos="top" playsAs={extras?.playsAs?.[flipped ? "me" : "opp"]} />}
        bottom={<PlayerBar who={flipped ? "opp" : "me"} pos="bottom" playsAs={extras?.playsAs?.[flipped ? "opp" : "me"]} />}
        board={<GameBoardArea />}
        aside={<GamePanel resultSlots={resultSlots} extras={extras} />}
        footer={<GameActionBar resultSlots={resultSlots} botActions={extras?.botActions} />}
      />
    </div>
    </PlaysAsContext.Provider>
  );
}
