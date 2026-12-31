"use client";
// The in-game Board settings sheet (phase-10 plan §4.19, D19; reuses the §4.6/§4.7 controls). Desktop and iPad
// landscape: a NON-modal right-side panel (360 px, `aria-modal="false"`): the live board stays visible and playable
// and is the preview. iPad portrait and phones: a modal bottom sheet at 60 % that leaves the top of the board in view,
// with "Your clock is running." while the viewer's clock runs. Back (or Esc, or ×) closes it; the game never unmounts.
// Controls write the same synced leaves as Settings (same frame on the live board, debounced PATCH, other tabs).
import Link from "next/link";
import { useEffect, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { IconButton } from "@/components/ui/icon-button";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { clockSourceFor } from "@/features/game/clock/clockStore";
import { useController, useGame } from "@/features/game/screen/GameContext";
import { BoardControls, PiecesControls } from "./BoardSection";
import { SoundLevelControls } from "./SoundsSection";
import { SettingGroup } from "./SettingsDetail";
import { closeBoardSettings } from "./board-sheet-url";
import { trackSettings } from "./telemetry";

const SHEET_MQ = "(max-width: 600px), (max-width: 1100px) and (orientation: portrait)";
export const CLOCK_RUNNING_NOTE = "Your clock is running.";
export const AFTER_GAME_NOTE = "More settings are in Settings after your game.";

function useMyClockRunning(): boolean {
  const controller = useController();
  const me = useGame((g) => (g.state.you.role === "player" ? (g.state.you.color ?? null) : null));
  const src = clockSourceFor(controller);
  return useSyncExternalStore(
    (l) => (me ? src.subscribe(me, l) : () => undefined),
    () => (me ? src.get(me).running : false),
    () => false,
  );
}

/** The sheet's body (shared by both forms and the demo screen). */
export function BoardSettingsBody({ live, clockRunning }: { live: boolean; clockRunning: boolean }) {
  return (
    <div className="flex flex-col" data-testid="board-settings-body">
      {clockRunning ? (
        <p className="m-0 pb-1 text-ui text-cb-warn" data-testid="board-settings-clock">
          {CLOCK_RUNNING_NOTE}
        </p>
      ) : null}
      <BoardControls inGame />
      <PiecesControls inGame />
      <SettingGroup title="Sound">
        <SoundLevelControls />
      </SettingGroup>
      <div className="pt-3 pb-1">
        {live ? (
          <p className="m-0 text-ui text-cb-text-soft" data-testid="board-settings-footer">
            {AFTER_GAME_NOTE}
          </p>
        ) : (
          <Link
            href="/settings/board"
            className="inline-flex min-h-11 items-center text-sm underline underline-offset-3"
            data-testid="board-settings-all"
          >
            All settings
          </Link>
        )}
      </div>
    </div>
  );
}

export function BoardSettingsSheet() {
  const asSheet = useMediaQuery(SHEET_MQ);
  const live = useGame((g) => g.state.you.role === "player" && g.state.phase !== "ended");
  const clockRunning = useMyClockRunning();
  useEffect(() => {
    // §4.19: the in-game sheet is the Board section opened from a game.
    trackSettings("settings_section_opened", { section: "board", from: "game" });
  }, []);
  const close = (open: boolean) => {
    if (!open) closeBoardSettings();
  };

  if (asSheet) {
    return (
      <Sheet open onOpenChange={close}>
        <SheetContent title="Board settings" height="60" data-testid="board-settings-sheet" data-surface="sheet">
          <BoardSettingsBody live={live} clockRunning={live && clockRunning} />
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <DialogPrimitive.Root open modal={false} onOpenChange={close}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-modal="false"
          aria-describedby={undefined}
          data-testid="board-settings-sheet"
          data-surface="panel"
          onInteractOutside={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
          onFocusOutside={(e) => e.preventDefault()}
          className="fixed top-0 right-0 bottom-0 z-(--cb-z-dialog) flex w-[360px] max-w-full flex-col border-l border-cb-border bg-cb-surface text-cb-text shadow-[var(--cb-shadow-dialog)] outline-none"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-cb-border py-2 pr-2 pl-4">
            <DialogPrimitive.Title className="m-0 font-serif text-[1.375rem] font-normal">Board settings</DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <IconButton variant="ghost" size="sm" label="Close board settings" icon={<X />} />
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4" role="region" aria-label="Board settings" tabIndex={0}>
            <BoardSettingsBody live={live} clockRunning={live && clockRunning} />
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
