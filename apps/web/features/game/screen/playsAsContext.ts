"use client";

// fix-r8 (A6, staging pass 59201199: an ended legend game read "This game has already ended. Engine 2200 won by
// resignation on move 12."): the parts a legend game's two sides take (GameViewExtras.playsAs, "Kasparov" /
// "Topalov"), for the result lines that name the opponent. The engine's bar keeps its strength in its title (fix-r7).
import { createContext, useContext } from "react";

export const PlaysAsContext = createContext<{ me: string; opp: string } | null>(null);

export function usePlaysAs(): { me: string; opp: string } | null {
  return useContext(PlaysAsContext);
}
