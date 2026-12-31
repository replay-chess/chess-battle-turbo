"use client";

import { useEffect, useRef } from "react";
import { trackShell } from "@/lib/analytics/shell-events";
import { COARSE_MQ } from "@/lib/layout/media-queries";
import {
  CHORD_TIMEOUT_MS,
  MODAL_OPEN_SELECTOR,
  SHELL_DIALOG_ATTR,
  shellChords,
  classifyKeydown,
  createChordMachine,
  isEditableTarget,
  type ChordMachine,
} from "@/lib/shell/keys";
import { destinationChords, type NavFlags } from "@/lib/nav/destinations";
import { singleKeyEnabledNow } from "@/lib/shell/prefs";
import type { DestinationKey } from "@/lib/shell/types";

const CHORD_DEST: Record<string, DestinationKey> = {
  "/play": "play",
  "/legends": "legends",
  "/games": "review",
  "/home": "home",
  "/train/bank": "bank",
  "/train/weakness": "weakness",
};

/** P6: G then W lands with `?from=chord` (the profile's `weakness_viewed.entry`, phase-06 plan §10.1). */
const CHORD_ENTRY: Record<string, string> = { "/train/weakness": "/train/weakness?from=chord" };

/** A modal that is not one of the shell's own dialogs is open (legacy modals, Clerk, iOS install). */
function nonShellModalOpen(): boolean {
  for (const el of document.querySelectorAll(MODAL_OPEN_SELECTOR)) {
    if (!el.closest(`[${SHELL_DIALOG_ATTR}]`)) return true;
  }
  return false;
}

/**
 * The shell's one keydown listener (SPEC 8.2 Keys, D20). ⌘K/Ctrl+K toggles the
 * palette everywhere; `/`, `?` and the G chords need a fine pointer, no field,
 * no modal and the Single-Key Shortcuts switch on.
 */
export function useShellKeys({
  paletteOpen,
  shortcutsOpen,
  setPaletteOpen,
  setShortcutsOpen,
  navigate,
  demo = false,
  reviewV3 = false,
  navFlags,
}: {
  paletteOpen: boolean;
  shortcutsOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  navigate: (href: string) => void;
  demo?: boolean;
  /** `review-v3`: G then R goes to My Games (P3). */
  reviewV3?: boolean;
  /**
   * The shell's destination flags: G then H (Home) and G then M (Mistake Bank) with `home` / `train` (P5); G then W
   * (Weakness Profile) with `train` and `weakness` (P6).
   */
  navFlags?: NavFlags;
}) {
  const chords = useRef<{ id: string; machine: ChordMachine } | null>(null);
  const home = navFlags?.home === true;
  const train = navFlags?.train === true;
  const weakness = navFlags?.weakness === true;
  const accountV3 = navFlags?.["account-v3"] === true;

  useEffect(() => {
    const id = `${reviewV3}/${home}/${train}/${weakness}/${accountV3}`;
    if (chords.current?.id !== id) {
      const table = { ...shellChords({ reviewV3 }), ...destinationChords({ "review-v3": reviewV3, home, train, weakness, "account-v3": accountV3 }) };
      chords.current = { id, machine: createChordMachine({ timeoutMs: CHORD_TIMEOUT_MS, chords: table }) };
    }
    const machine = chords.current.machine;

    const onKeyDown = (e: KeyboardEvent) => {
      const action = classifyKeydown(e, {
        coarse: window.matchMedia(COARSE_MQ).matches,
        singleKeyEnabled: singleKeyEnabledNow(),
        modalOpen: nonShellModalOpen(),
        shellDialogOpen: paletteOpen || shortcutsOpen,
        editable: isEditableTarget(e.target),
      });
      switch (action) {
        case "palette": {
          e.preventDefault();
          if (shortcutsOpen) {
            // Never stack modals: the shortcuts dialog gives way to the palette.
            setShortcutsOpen(false);
            setPaletteOpen(true);
          } else {
            setPaletteOpen(!paletteOpen);
          }
          if (!paletteOpen) trackShell({ name: "shell_palette_opened", via: "shortcut" }, { demo });
          return;
        }
        case "slash":
          e.preventDefault();
          setPaletteOpen(true);
          trackShell({ name: "shell_palette_opened", via: "slash" }, { demo });
          return;
        case "help":
          e.preventDefault();
          setShortcutsOpen(true);
          trackShell({ name: "shell_shortcuts_opened", via: "key" }, { demo });
          return;
        case "chord-key": {
          const result = machine.press(e.code, e.key, e.timeStamp || performance.now());
          if (result.navigate) {
            e.preventDefault();
            const dest = CHORD_DEST[result.navigate];
            if (dest) trackShell({ name: "shell_nav_click", dest, surface: "chord" }, { demo });
            navigate(CHORD_ENTRY[result.navigate] ?? result.navigate);
          }
          return;
        }
        default:
          return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paletteOpen, shortcutsOpen, setPaletteOpen, setShortcutsOpen, navigate, demo, reviewV3, home, train, weakness, accountV3]);
}
