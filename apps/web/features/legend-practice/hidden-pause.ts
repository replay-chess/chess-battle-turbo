// P8 (phase-08 §8.5 "Pause"): both clocks pause while the tab is hidden (P2's runner: the human's clock through
// `runner.hide`, the engine's by shifting its clock), and on return the member is told why the clocks did not run.

export const HIDDEN_PAUSE_TEXT = "Paused while this tab was hidden";

/**
 * Tracks one tab's visibility against the game's phase: `hidden` while the game is being played arms the notice, the
 * next `visible` fires it once. A tab hidden during the study, before the first move or after the end shows nothing
 * (no clock ran then).
 */
export function hiddenPauseTracker(onReturn: () => void) {
  let armed = false;
  return {
    visibility(state: "hidden" | "visible", playing: boolean): void {
      if (state === "hidden") {
        armed = playing;
        return;
      }
      if (armed) {
        armed = false;
        if (playing) onReturn();
      }
    },
  };
}
