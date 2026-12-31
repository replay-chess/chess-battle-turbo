"use client";

// The legend game's in-game controls (phase-08 plan S3, D8-8; board V3TryGameKT action bar "Restart · ⋯"):
//   - Restart: a new game from the same position, same colour; the server aborts this IN_PROGRESS game whatever its
//     ply count (it never shows in /games). With two or more of the member's own moves it asks first
//     (`restart_confirm`: "Restart from the position? This game is discarded." Keep Playing / Restart);
//   - Assists: Hint (H) and Takeback (U) are opt-in. Off by default; the toggle reveals both buttons and lets the keys
//     work. Each use is recorded in `meta.assists` (P2), so the review shows it.
// Rendered by GameActions in place of P2's bot buttons (Hint, Undo) when the game is a legend practice game.

import { useState } from "react";
import type { LegendBlock } from "@repo/contracts/http/games";
import { splitMoves } from "@repo/game-core/rules/chess";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { useCreateGameErrorToast } from "@/features/game/screen/CreateGameError";
import { useController, useGame } from "@/features/game/screen/GameContext";
import { IconHint, IconReload, IconUndo } from "@/features/game/screen/icons";
import { BUTTONS } from "@/features/game/copy";

export const RESTART_TITLE = "Restart from the position?";
export const RESTART_BODY = "This game is discarded.";
const STACK_QUERY = "(orientation: portrait), (max-width: 650px)";

type AssistController = { setAssists?: (on: boolean) => void; assistsOn?: () => boolean };

/** Plies the member made since the start (restart asks first from 2). */
export function memberPlies(moves: string, startFen: string, me: "w" | "b"): number {
  const first = startFen.trim().split(/\s+/)[1] === "b" ? "b" : "w";
  return splitMoves(moves).filter((_, i) => (i % 2 === 0 ? first : first === "w" ? "b" : "w") === me).length;
}

function RestartBody({ onKeep, onRestart }: { onKeep: () => void; onRestart: () => void }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: 4 }}>
      <span id="legend-restart-title" style={{ fontWeight: 600 }}>
        {RESTART_TITLE}
      </span>
      <span className="g-body">{RESTART_BODY}</span>
      <div style={{ display: "flex", gap: 6 }}>
        <button type="button" className="g-act g-grow" onClick={onKeep} autoFocus data-testid="restart-keep">
          {BUTTONS.keepPlaying}
        </button>
        <button type="button" className="g-act g-grow" onClick={onRestart} data-testid="restart-confirm">
          {BUTTONS.restart}
        </button>
      </div>
    </div>
  );
}

export function LegendInGameActions({ legend, variant }: { legend: LegendBlock; variant: "row" | "bar" }) {
  const controller = useController() as ReturnType<typeof useController> & AssistController;
  const moves = useGame((g) => g.state.moves);
  // The create in flight (fix-b, staging m13): Restart took ~5 s with no feedback.
  const creating = useGame((g) => g.bot?.creating ?? null);
  const startFen = useGame((g) => g.state.startFen);
  const me = useGame((g) => g.state.you.color ?? "w");
  const [confirm, setConfirm] = useState(false);
  const [assists, setAssistsState] = useState(() => controller.assistsOn?.() ?? false);
  const stack = useMediaQuery(STACK_QUERY);
  // fix-r11 item 3: a refused Restart says why. fix-r12 item B (staging 7428ca70: the countdown inside the side panel's
  // toolbar squeezed Restart to 22 px and Hint covered it): in game, at every width, it is a toast (the shell's toaster:
  // top right on desktop, above the bottom bars on phones), never inside the toolbar; the result card shows the row.
  const live = useGame((g) => g.state.phase !== "ended");
  useCreateGameErrorToast(live);
  const cls = variant === "row" ? "g-act g-grow2" : "g-foot__btn";
  const sfx = variant === "bar" ? "-bar" : "";
  const size = variant === "row" ? 16 : 18;

  const restart = () => {
    setConfirm(false);
    controller.restart?.();
  };
  const askRestart = () => {
    if (memberPlies(moves, startFen, me) >= 2) setConfirm(true);
    else restart();
  };
  const toggleAssists = () => {
    const next = !assists;
    controller.setAssists?.(next);
    setAssistsState(next);
  };

  // With Assists on, the side panel's row holds seven controls in ~340 px: Restart becomes a 44 px icon button too, its
  // name kept for screen readers and the tooltip (round 2: the round-1 row still squeezed "Restart" at 1440×683).
  const restartLabel = creating === "restart" ? BUTTONS.starting : BUTTONS.restart;
  const compactRestart = variant === "row" && assists;
  const restartButton = (
    <button
      type="button"
      className={compactRestart ? "g-act g-sq44" : cls}
      onClick={askRestart}
      disabled={creating !== null}
      aria-busy={creating === "restart" || undefined}
      title={compactRestart ? BUTTONS.restart : undefined}
      data-testid={`legend-restart${sfx}`}
      data-legend={legend.slug}
    >
      <IconReload size={size} />
      {compactRestart ? <span className="sr-only">{restartLabel}</span> : restartLabel}
    </button>
  );

  return (
    <>
      {/* In the panel's row (side mode) Hint and Takeback are 44 px icon buttons: with their labels the row needed
          more than the 360 px aside, and "Restart" was squeezed to "Restar" (staging 2026-12-04, 1440×683). The keys
          (H, U) and the tooltips name them; the phone bar keeps its labels. */}
      {assists ? (
        <>
          <button
            type="button"
            className={variant === "row" ? "g-act g-sq44" : cls}
            onClick={() => controller.hint?.()}
            aria-label={variant === "row" ? BUTTONS.hint : undefined}
            title={variant === "row" ? `${BUTTONS.hint} (H)` : undefined}
            data-testid={`hint-button${sfx}`}
          >
            <IconHint size={size} />
            {variant === "row" ? null : BUTTONS.hint}
          </button>
          <button
            type="button"
            className={variant === "row" ? "g-act g-sq44" : cls}
            onClick={() => controller.undo?.()}
            aria-label={variant === "row" ? BUTTONS.undo : undefined}
            title={variant === "row" ? `${BUTTONS.undo} (U)` : undefined}
            data-testid={`undo-button${sfx}`}
          >
            <IconUndo size={size} />
            {variant === "row" ? null : BUTTONS.undo}
          </button>
        </>
      ) : null}
      {/* The same tree on the server and the client (the media query only opens one or the other): a popover next to
          the button in side mode, a bottom sheet on phones. */}
      {variant === "row" ? (
        <Popover open={confirm && !stack} onOpenChange={setConfirm}>
          <PopoverAnchor asChild>
            <span style={{ display: "inline-flex", flex: "1 1 0", minWidth: 0 }}>{restartButton}</span>
          </PopoverAnchor>
          <PopoverContent width={260} side="top" aria-labelledby="legend-restart-title" data-testid="restart-confirm-popover">
            <RestartBody onKeep={() => setConfirm(false)} onRestart={restart} />
          </PopoverContent>
        </Popover>
      ) : (
        restartButton
      )}
      <Sheet open={confirm && (variant === "bar" || stack)} onOpenChange={setConfirm}>
        <SheetContent title={RESTART_TITLE} hideTitle data-testid="restart-confirm-sheet">
          <RestartBody onKeep={() => setConfirm(false)} onRestart={restart} />
        </SheetContent>
      </Sheet>
      <button
        type="button"
        className={variant === "row" ? "g-act g-sq44" : "g-foot__btn"}
        onClick={toggleAssists}
        aria-pressed={assists}
        aria-label={assists ? "Assists on: Hint and Takeback" : "Turn on assists: Hint and Takeback"}
        title="Assists"
        data-testid={`legend-assists${sfx}`}
      >
        <IconHint size={size} />
        {variant === "bar" ? "Assists" : null}
      </button>
    </>
  );
}
