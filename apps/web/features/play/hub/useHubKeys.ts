"use client";
// The hub's keys (phase-09 plan §4.1 "Interactions and keys"; rows registered in the `?` list as PLAY_HUB_SHORTCUTS,
// lib/shell/shortcuts.ts): `1`–`4` Legend, Bot, Friend, Online · `/` focuses the legend search (Legend tab; it takes
// the key from the palette while the hub is on that tab) · Enter the CTA (focus not on a control or field) · `F` flips
// the preview. Same gates as the shell and the trainer (SPEC D20, WCAG 2.1.4): single keys need a fine pointer, the
// Single-Key Shortcuts switch on, no editable field and no modal. ←/→ in the tablist, ↑/↓ in the list and Esc in the
// search belong to those widgets.
//
// The listener is on `document` (it runs before the shell's `window` listener), and a handled key is
// `preventDefault`ed, which the shell's `classifyKeydown` ignores: so `/` on the Legend tab never opens the palette.
import { useEffect, useRef } from "react";
import { COARSE_MQ } from "@/lib/layout/media-queries";
import { isEditableTarget, MODAL_OPEN_SELECTOR, type KeyLike } from "@/lib/shell/key-target";
import { singleKeyEnabledNow } from "@/lib/shell/prefs";

export type HubKey = "tab-1" | "tab-2" | "tab-3" | "tab-4" | "search" | "primary" | "flip";

export type HubKeyContext = {
  coarse: boolean;
  singleKeyEnabled: boolean;
  editable: boolean;
  modalOpen: boolean;
  /** Focus is on a control Enter already activates (a button, a link, an option, a field). */
  onControl: boolean;
};

/** Elements Enter already activates. */
export const HUB_CONTROL_SELECTOR = 'button, a[href], [role="button"], [role="option"], [role="tab"], [role="radio"], [role="switch"], [role="menuitem"], summary, input, select, textarea';

const CODES: Record<string, HubKey> = {
  Digit1: "tab-1",
  Digit2: "tab-2",
  Digit3: "tab-3",
  Digit4: "tab-4",
  Numpad1: "tab-1",
  Numpad2: "tab-2",
  Numpad3: "tab-3",
  Numpad4: "tab-4",
  KeyF: "flip",
};

function codeOf(e: KeyLike): string {
  if (e.code) return e.code;
  if (/^[1-4]$/.test(e.key)) return `Digit${e.key}`;
  if (e.key === "f" || e.key === "F") return "KeyF";
  return "";
}

/** The action a keydown means on the hub, or null. Pure (useHubKeys.test.ts). */
export function hubKeyFor(e: KeyLike & { shiftKey?: boolean }, ctx: HubKeyContext): HubKey | null {
  if (e.defaultPrevented || e.isComposing || e.key === "Process" || e.repeat) return null;
  const altGraph = e.getModifierState?.("AltGraph") ?? false;
  if (e.metaKey || (e.ctrlKey && !altGraph) || (e.altKey && !altGraph)) return null;
  if (ctx.coarse || !ctx.singleKeyEnabled || ctx.editable || ctx.modalOpen) return null;
  if (e.key === "/") return "search";
  if (e.shiftKey) return null;
  if (e.key === "Enter") return ctx.onControl ? null : "primary";
  return CODES[codeOf(e)] ?? null;
}

export type HubKeyHandlers = Partial<Record<HubKey, () => boolean>>;

/** One document listener while mounted; a handler returns true when it acted (then the key is consumed). */
export function useHubKeys(handlers: HubKeyHandlers, enabled = true): void {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('[role="menu"], [role="menubar"], [role="dialog"]')) return;
      const key = hubKeyFor(e, {
        coarse: window.matchMedia(COARSE_MQ).matches,
        singleKeyEnabled: singleKeyEnabledNow(),
        editable: isEditableTarget(e.target),
        modalOpen: document.querySelector(MODAL_OPEN_SELECTOR) !== null,
        onControl: target !== null && target.closest(HUB_CONTROL_SELECTOR) !== null,
      });
      if (!key) return;
      if (ref.current[key]?.()) e.preventDefault();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
