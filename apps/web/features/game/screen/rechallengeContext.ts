"use client";

// fix-r6: the started-from practice position's slug of the game on screen (the page's read; null for a standard start
// and for bot games). The card's "New Challenge with <name>" repeats that position (features/game/rechallenge.ts).
import { createContext, useContext } from "react";

export const PositionSlugContext = createContext<string | null>(null);

export function usePositionSlug(): string | null {
  return useContext(PositionSlugContext);
}
