"use client";

// The panel (plan 4.2, 4.4): BoardStage's aside. Side mode (desktop, iPad L): header, zone or result card, status
// line, move list, offer bars, in-panel toast, action row; its edges line up with the player bars. Stack mode
// (phones, iPad P): zone, status, move strip, offer bars and toast under the board; the header and the move list
// hide (the list opens in a Sheet), and the controls move to BoardStage's footer.
// P12 (phase-12 plan §4.6, `tournaments-v3`): an arena game's header reads "Arena · 5+3", the arena strip takes the zone
// slot while no other zone is active, and useTournamentGame (mounted with the panel for the whole game) keeps the
// arena room, the strip's live values and the result card's tournament line.

import { TopBarTitle } from "@/components/shell/TopBarTitle";
import { copyCtx, headerRight, plyLabel, STATUS_ALERT, statusText } from "../copy";
import { GameActionRow } from "./GameActions";
import { useGame, useView } from "./GameContext";
import { GameOverCard, type ResultSlots } from "./GameOverCard";
import type { GameViewExtras } from "./GameView";
import { GameToast } from "./GameToast";
import { InGameChips } from "./InGameChips";
import { gameSans, MoveList } from "./MoveList";
import { MoveStrip } from "./MoveStrip";
import { OfferBar } from "./OfferBar";
import { arenaHeaderRight, useArenaInfo, useTournamentGame } from "./zones/TournamentStrip";
import {
  AbortZone,
  CoachZone,
  DisconnectedZone,
  EndedZone,
  LoadingZone,
  ReconnectZone,
  ServerErrorZone,
  SpectatingZone,
  StudyZone,
  TournamentStrip,
  ViewingZone,
  WaitingZone,
} from "./zones/Zones";

export function GamePanel({ resultSlots, extras }: { resultSlots?: ResultSlots; extras?: GameViewExtras }) {
  const state = useGame((g) => g.state);
  const ctx = copyCtx(state);
  useTournamentGame();
  const arenaRight = arenaHeaderRight(useArenaInfo(), state.tc?.label, state.phase === "ended");
  return (
    <div className="g-side" data-testid="game-panel" aria-label="Game panel">
      {/* P8 (phase-08 S3): a legend practice game brings its own strip, header and phone title. */}
      {extras?.panelTop ?? null}
      {extras?.header ?? (
        <div className="g-head" data-g-side="">
          <span className="g-lbl" data-testid="game-header-left">
            {state.header.left}
          </span>
          <span className="g-lbl" data-testid="game-header-right">
            {arenaRight ?? headerRight(state, ctx.spectator)}
          </span>
        </div>
      )}
      <TopBarTitle>
        {extras?.topbarTitle ??
          (arenaRight && state.phase !== "ended" && state.header.left ? (
            // P12 (§4.6; verify-1-cycle-2 UI 2): phones and iPad portrait have no panel header, so the top bar names the
            // arena's position ("Topalov vs Shirov, Linares 1998 · Arena · 10+0"); the label truncates, the clock stays.
            <span className="g-lbl" style={{ display: "flex", minWidth: 0, gap: "0.35em" }} data-testid="game-topbar-title">
              <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} data-testid="game-topbar-position">
                {state.header.left}
              </span>
              <span aria-hidden="true">·</span>
              <span style={{ flex: "none" }}>{arenaRight}</span>
            </span>
          ) : (
            <span className="g-lbl" data-testid="game-topbar-title">
              {arenaRight ?? headerRight(state, ctx.spectator)}
            </span>
          ))}
      </TopBarTitle>
      <InGameChips />
      <PanelZone resultSlots={resultSlots} study={extras?.study} />
      <StatusLine />
      <div data-g-side="" style={{ display: "contents" }}>
        <MoveList />
      </div>
      <MoveStrip />
      {/* The dock: the offer bars (draw received, rematch) and the game toasts. Side mode: no box of its own, they sit
          above the action row as before. Stack mode: it sticks to the bottom of the strip under the board, just above
          the control bar (plan 4.2 rules 2 and 5), so a draw offer's Accept / Decline and "… declined the draw" are on
          screen even where that strip is 64 px tall (531×682: both were under the control bar; staging 2026-12-03). */}
      <div className="g-dock" data-testid="game-dock">
        <OfferBar />
        <GameToast />
      </div>
      <GameActionRow botActions={extras?.botActions} />
    </div>
  );
}

function PanelZone({ resultSlots, study }: { resultSlots?: ResultSlots; study?: React.ReactNode }) {
  const view = useView();
  const state = useGame((g) => g.state);
  const viewPly = useGame((g) => g.view);
  switch (view.zone) {
    case "loading":
      return <LoadingZone />;
    case "waiting":
      return <WaitingZone />;
    case "study":
      return study ?? <StudyZone />;
    case "coach":
      return <CoachZone />;
    case "viewing":
      return <ViewingZone label={viewPly === null ? "" : plyLabel(state, viewPly, gameSans(state))} />;
    case "reconnect":
      return <ReconnectZone />;
    case "disc":
      return <DisconnectedZone />;
    case "abort":
      return <AbortZone />;
    case "error":
      return <ServerErrorZone />;
    case "ended":
      return <EndedZone />;
    case "spect":
      return <SpectatingZone />;
    case "result":
      return <GameOverCard slots={resultSlots} />;
    default:
      // P12: no zone is active, so an arena game shows its strip (renders nothing for every other game).
      return <TournamentStrip />;
  }
}

function StatusLine() {
  const view = useView();
  const state = useGame((g) => g.state);
  if (!view.status) return null;
  const text = statusText(view.status, copyCtx(state), state);
  if (!text) return null;
  return (
    <div className="g-status" role="status" data-tone={STATUS_ALERT.has(view.status.code) ? "bad" : undefined} data-testid="game-status">
      {text}
    </div>
  );
}
