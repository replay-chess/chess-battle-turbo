"use client";

// The §8.5 status on return to a legend practice game that was paused while its tab was hidden (an info toast, so it
// shows in every layout: the side panel, the phone sheet). No DOM of its own.
import { useEffect, useRef } from "react";
import { notify } from "@/components/ui/toast";
import { useGame } from "@/features/game/screen/GameContext";
import { HIDDEN_PAUSE_TEXT, hiddenPauseTracker } from "./hidden-pause";

export function HiddenPauseNotice() {
  const playing = useGame((g) => g.state.phase === "playing");
  const playingRef = useRef(playing);
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);

  useEffect(() => {
    const tracker = hiddenPauseTracker(() => notify.info(HIDDEN_PAUSE_TEXT, { id: "legend-hidden-pause" }));
    const onChange = () => tracker.visibility(document.visibilityState === "hidden" ? "hidden" : "visible", playingRef.current);
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return null;
}
