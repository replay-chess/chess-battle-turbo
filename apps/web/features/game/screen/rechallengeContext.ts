"use client";

// fix-r6: the started-from practice position's slug of the game on screen (the page's read; null for a standard start
// and for bot games). The card's "New Challenge with <name>" repeats that position (features/game/rechallenge.ts).
import { createContext, useContext } from "react";

export const PositionSlugContext = createContext<string | null>(null);

export function usePositionSlug(): string | null {
  return useContext(PositionSlugContext);
}

/**
 * fix-r8 (A5): whether the challenge API (CHL-1) is on for this viewer, as the game page's server read it (`play-hub-v3`);
 * null outside a game page that knows (the card then reads the client flag). The client flag comes from the viewer
 * payload in the query cache, which a game page does not always hold yet, so it is not the source of truth here.
 */
export const ChallengesEnabledContext = createContext<boolean | null>(null);

export function useChallengesEnabled(): boolean | null {
  return useContext(ChallengesEnabledContext);
}
