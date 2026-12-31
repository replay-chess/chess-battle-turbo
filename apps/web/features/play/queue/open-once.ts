// Opens each matched game once (regression: queue-duplicate-game-navigation, INTEGRATE-FULL §5.2). The match-found
// effect schedules `router.replace("/game/<ref>")` one second after `startsAt`; while a cold game route compiles the
// queue screen stays mounted, and any re-render that re-ran the effect scheduled the navigation again, so the game was
// requested a second time about 11 s later. Go to the Board shares the same slot, so an early click and the timer never
// both navigate.

/** A one-slot memory of the last game this screen opened. */
export type OpenSlot = { current: string | null };

/** True (and remembers `ref`) the first time a game is opened; false for every later call with the same ref. */
export function claimGameOpen(slot: OpenSlot, ref: string): boolean {
  if (slot.current === ref) return false;
  slot.current = ref;
  return true;
}
