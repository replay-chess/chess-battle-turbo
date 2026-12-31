"use client";
// The BoardStage mode an element sits in (side | stack), read from the stage's own `--rc-mode` (components/layout/
// board-stage.css sets it with the same container queries that show and hide the `[data-g-side]` / `[data-g-stack]`
// variants), so JS and CSS can never disagree about which variant is on screen. null until mounted (the server render
// and the first client render keep both variants; CSS shows one), then kept current with a ResizeObserver on the stage.
//
// fix-r3 (staging 2026-12-04 N5): the phone game page carried the side row's ⋯ button as a hidden 0×0 twin of the
// control bar's "More", with the same accessible name; a tool driving the page through its accessibility tree pressed
// the hidden one and nothing opened. GameActions renders each control set in its own mode only.
import { useEffect, useRef, useState, type RefObject } from "react";

export type StageMode = "side" | "stack";

/** `--rc-mode` of the stage around `el` (null when there is none or it is not set). */
export function stageModeOf(el: Element | null): StageMode | null {
  const stage = el?.closest(".rc-stage__in");
  if (!stage) return null;
  const v = getComputedStyle(stage).getPropertyValue("--rc-mode").trim();
  return v === "side" || v === "stack" ? v : null;
}

export function useStageMode<T extends HTMLElement>(): [RefObject<T | null>, StageMode | null] {
  const ref = useRef<T | null>(null);
  const [mode, setMode] = useState<StageMode | null>(null);
  useEffect(() => {
    const el = ref.current;
    const stage = el?.closest(".rc-stage");
    if (!el || !stage) return;
    const read = () => setMode(stageModeOf(el));
    read();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(read) : null;
    ro?.observe(stage);
    return () => ro?.disconnect();
  }, []);
  return [ref, mode];
}
