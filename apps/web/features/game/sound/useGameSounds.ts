"use client";

// Plays the game sounds (P2 plan 4.6.2) while the screen's sound pref is on (`M`, the ⋯ menu; `rc:sound:v1`).
// The bank is unlocked by the first pointer or key gesture on the page, never at mount. Cues come from comparing
// consecutive store states (sound/events.ts), so live, bot and demo controllers all sound the same.
// Phase 10 (plan §4.8, §13 WP2.5): cues go through the app's sound engine (lib/sound/engine.ts), which applies the
// synced master volume, Board sounds and Low-time tick switches when `account-v3` is on (and nothing otherwise).

import { useEffect, useRef } from "react";
import { useLowTimeAlert } from "../clock/useLowTimeAlert";
import { useController, usePrefs } from "../screen/GameContext";
import { soundCues } from "./events";
import { getSoundEngine } from "@/lib/sound/engine";

export function useGameSounds(): void {
  const controller = useController();
  const { sound } = usePrefs();
  const on = useRef(sound);
  useEffect(() => {
    on.current = sound;
  }, [sound]);

  // First gesture → unlock (create the AudioContext, fetch and decode the files once per tab).
  useEffect(() => {
    if (!sound) return;
    const engine = getSoundEngine();
    if (engine.unlocked) return;
    const unlock = () => {
      void engine.unlock();
      remove();
    };
    const opts = { capture: true, passive: true } as const;
    const remove = () => {
      window.removeEventListener("pointerdown", unlock, opts);
      window.removeEventListener("keydown", unlock, opts);
    };
    window.addEventListener("pointerdown", unlock, opts);
    window.addEventListener("keydown", unlock, opts);
    return remove;
  }, [sound]);

  useEffect(
    () =>
      controller.store.subscribe((next, prev) => {
        if (!on.current) return;
        const cues = soundCues(prev, next);
        if (!cues.length) return;
        const engine = getSoundEngine();
        for (const c of cues) engine.play(c.name, c.gain, "board");
      }),
    [controller],
  );

  useLowTimeAlert(() => {
    if (on.current) getSoundEngine().play("tenseconds", 1, "lowTime");
  });
}
