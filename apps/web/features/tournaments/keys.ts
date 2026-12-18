"use client";
// The tournament screens' single keys (phase-12 plan §4.1 "Keyboard", §4.3 "Interactions", §4.4 "Keyboard"), listed in
// the P1 `?` sheet while each screen is mounted (registerPageShortcuts, scope `play`: tournaments live under Play; only
// one of these screens is mounted at a time, and never with the Play hub). Keys never fire while an input has focus or
// a dialog is open (lib/shell/key-target.ts); Esc (cancel the search) is handled but not listed, because the sheet's
// Everywhere section owns it.
import { useEffect, useRef } from "react";
import { isEditableTarget, MODAL_OPEN_SELECTOR } from "@/lib/shell/key-target";
import { registerPageShortcuts, type ShortcutSection } from "@/lib/shell/shortcuts";

export const LIST_SHORTCUTS: ShortcutSection & { scope: "play" } = {
  title: "Tournaments",
  scope: "play",
  rows: [
    { id: "tn-tabs", label: "Live, upcoming or finished", keys: [["←"], ["→"]] },
    { id: "tn-rows", label: "Move through the tournaments", keys: [["↑"], ["↓"]] },
    { id: "tn-open", label: "Open the selected tournament", keys: [["Enter"]] },
    { id: "tn-invite", label: "Join with an invite link", keys: [["I"]] },
  ],
};

export const LOBBY_SHORTCUTS: ShortcutSection & { scope: "play" } = {
  title: "In a Tournament Lobby",
  scope: "play",
  rows: [
    { id: "tn-copy", label: "Copy the invite link", keys: [["C"]] },
    { id: "tn-join", label: "Join the tournament", keys: [["J"]] },
    { id: "tn-start", label: "Start now (host)", keys: [["S"]] },
  ],
};

export const ARENA_SHORTCUTS: ShortcutSection & { scope: "play" } = {
  title: "In the Arena",
  scope: "play",
  rows: [
    { id: "tn-find", label: "Find a match, or cancel the search", keys: [["F"]] },
    { id: "tn-go", label: "Go to the game when matched", keys: [["Enter"]] },
    { id: "tn-segments", label: "Standings or top board (phones)", keys: [["1"], ["2"]] },
    { id: "tn-watch", label: "Watch the top game", keys: [["W"]] },
  ],
};

/** Registers a section in the `?` sheet for as long as the screen is mounted. */
export function useShortcutSection(id: string, section: ShortcutSection & { scope: "play" }, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    return registerPageShortcuts(id, section);
  }, [id, section, enabled]);
}

export type KeyMap = Partial<Record<string, (e: KeyboardEvent) => void>>;

/** The key a single-key handler matches ("f", "escape", "enter", "1", "arrowup"…). */
export function keyName(e: Pick<KeyboardEvent, "key">): string {
  return e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
}

/** Document-level single keys for a screen; ignores modified keys, editable targets and open dialogs. */
export function useScreenKeys(map: KeyMap, enabled = true): void {
  const latest = useRef(map);
  useEffect(() => {
    latest.current = map;
  });
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.repeat) return;
      if (isEditableTarget(e.target)) return;
      if (typeof document !== "undefined" && document.querySelector(MODAL_OPEN_SELECTOR)) return;
      const fn = latest.current[keyName(e)];
      if (!fn) return;
      // A handled character key never also types: `I` opens the invite dialog and focuses its field, and the key's
      // default action would otherwise land there ("i44DNGAC0"; verify-2 UI finding 1).
      if (e.key.length === 1) e.preventDefault();
      fn(e);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [enabled]);
}
