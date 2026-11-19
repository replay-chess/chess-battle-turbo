"use client";

// The coach screen's keyboard shortcuts (phase-07 plan §4.2.5): fine pointers, outside editable fields, with the
// single-key switch on (P1 D20, WCAG 2.1.4), as the review's keys. Esc is the one key that also works from the
// question box (Stop while an answer streams; otherwise Back on desktop, blur / collapse on phones). `/` focuses the
// question box: the listener runs in the capture phase and marks the event handled, so the shell's own `/` (the
// palette, components/shell/useShellKeys.ts) sees `defaultPrevented` and stays closed. ↑ in an empty box and Enter
// live on the composer itself. The pure classifier is exported for useCoachKeys.test.ts.
import { useEffect, useRef } from "react";
import { COARSE_MQ } from "@/lib/layout/media-queries";
import { isEditableTarget, MODAL_OPEN_SELECTOR, type KeyLike } from "@/lib/shell/key-target";
import { singleKeyEnabledNow } from "@/lib/shell/prefs";

export type CoachKey = "focus" | "escape" | "chip-1" | "chip-2" | "chip-3" | "chip-4" | "board" | "listen" | "explain";

export interface CoachKeyContext {
  /** (hover: none) and (pointer: coarse). */
  coarse: boolean;
  singleKeyEnabled: boolean;
  editable: boolean;
  modalOpen: boolean;
  /** A menu or popover of the coach (⋯ Report, the shell's menus) owns its own keys. */
  menuOpen: boolean;
  /** Focus is on a button, link or other control that Space already activates. */
  onControl: boolean;
}

/** Elements Space activates on its own. */
export const COACH_CONTROL_SELECTOR = 'button, a[href], [role="button"], [role="menuitem"], summary, input, select, textarea';

const LETTERS: Record<string, CoachKey> = {
  Digit1: "chip-1",
  Digit2: "chip-2",
  Digit3: "chip-3",
  Digit4: "chip-4",
  KeyB: "board",
  KeyE: "explain",
};

function codeOf(e: KeyLike): string {
  if (e.code) return e.code;
  if (/^[a-z]$/i.test(e.key)) return `Key${e.key.toUpperCase()}`;
  if (/^[1-4]$/.test(e.key)) return `Digit${e.key}`;
  return "";
}

export function coachKeyFor(e: KeyLike & { shiftKey?: boolean }, ctx: CoachKeyContext): CoachKey | null {
  if (e.defaultPrevented || e.isComposing || e.key === "Process") return null;
  const altGraph = e.getModifierState?.("AltGraph") ?? false;
  if (e.metaKey || (e.ctrlKey && !altGraph) || (e.altKey && !altGraph)) return null;
  if (e.key === "Escape") return ctx.modalOpen || ctx.menuOpen || e.repeat ? null : "escape";
  if (e.repeat || ctx.coarse || !ctx.singleKeyEnabled || ctx.editable || ctx.modalOpen || ctx.menuOpen) return null;
  if (e.key === "/") return "focus";
  if (e.key === " " || e.code === "Space") return ctx.onControl ? null : "listen";
  if (e.shiftKey ?? e.getModifierState?.("Shift") ?? false) return null;
  return LETTERS[codeOf(e)] ?? null;
}

export interface CoachKeyHandlers {
  /** Returns true when the key did something (the event is then marked handled). */
  run(key: CoachKey, target: EventTarget | null): boolean;
}

function closest(target: EventTarget | null, selector: string): boolean {
  return target instanceof Element && target.closest(selector) !== null;
}

/** One window listener (capture phase) while the coach screen is mounted; reads the handlers through a ref. */
export function useCoachKeys(handlers: CoachKeyHandlers, enabled = true): void {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const key = coachKeyFor(e, {
        coarse: window.matchMedia(COARSE_MQ).matches,
        singleKeyEnabled: singleKeyEnabledNow(),
        editable: isEditableTarget(e.target),
        modalOpen: document.querySelector(MODAL_OPEN_SELECTOR) !== null,
        menuOpen: document.querySelector('[role="menu"][data-state="open"], [data-radix-popper-content-wrapper]') !== null,
        onControl: closest(e.target, COACH_CONTROL_SELECTOR),
      });
      if (key && ref.current.run(key, e.target)) e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);
}
