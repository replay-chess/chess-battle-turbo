// What this tab is doing right now, for the prompts that must not interrupt it (phase-11 plan §5.1 "Live-game
// signal", D13, §8.8; WP-H's install eligibility reads `firstGameDone`).
//   liveGameRef   the game this tab plays (a live or bot game the viewer is a player in, not yet over), else null. Set by
//                 P2's game store binding (features/game/store.ts `bindGameActivity`); the update prompt defers to it.
//   firstGameDone the viewer finished a game on this device at least once (localStorage `rc.firstGameDone`).
// Plain Zustand (no provider): the game screen and the (app) layout's prompts share it.
import { create } from "zustand";

export const FIRST_GAME_KEY = "rc.firstGameDone";

export type ActivityState = {
  liveGameRef: string | null;
  firstGameDone: boolean;
};

function readFirstGameDone(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(FIRST_GAME_KEY) === "1";
  } catch {
    return false;
  }
}

export const useActivity = create<ActivityState>()(() => ({
  liveGameRef: null,
  firstGameDone: readFirstGameDone(),
}));

/** A game this tab plays became live (or is still live). */
export function setLiveGame(ref: string): void {
  if (useActivity.getState().liveGameRef !== ref) useActivity.setState({ liveGameRef: ref });
}

/** The game is over or its screen went away. Only clears `ref` (another screen may have taken over). */
export function clearLiveGame(ref: string): void {
  if (useActivity.getState().liveGameRef === ref) useActivity.setState({ liveGameRef: null });
}

/** The viewer finished a game (any result). Persisted for the install prompt's "after the first game". */
export function markFirstGameDone(): void {
  if (!useActivity.getState().firstGameDone) useActivity.setState({ firstGameDone: true });
  try {
    localStorage.setItem(FIRST_GAME_KEY, "1");
  } catch {
    // private mode: the flag lasts for this tab
  }
}

/** Tests only. */
export function resetActivity(): void {
  useActivity.setState({ liveGameRef: null, firstGameDone: false });
}
