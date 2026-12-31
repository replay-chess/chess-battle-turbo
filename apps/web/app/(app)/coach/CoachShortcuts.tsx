"use client";

// The coach screen's section of the `?` list (phase-07 plan §4.2.6), registered while a coach page is mounted. The keys
// themselves are the screen's own listener (features/coach/useCoachKeys.ts); this only lists them. Listen (Space)
// shows with `coach-voice`. Renders nothing.
import { useEffect } from "react";
import { useFlag } from "@/lib/flags/client";
import { COACH_SHORTCUTS, COACH_SHORTCUTS_VOICE, registerPageShortcuts } from "@/lib/shell/shortcuts";

export function CoachShortcuts(): null {
  const voice = useFlag("coach-voice");
  useEffect(() => registerPageShortcuts("coach", voice ? COACH_SHORTCUTS_VOICE : COACH_SHORTCUTS), [voice]);
  return null;
}
