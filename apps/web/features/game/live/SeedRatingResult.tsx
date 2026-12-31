"use client";
// Seeds the result card's rating line from the stored changes of a finished rated game (lib/play/finished-ratings), so
// a reload shows the same "Blitz 1184 → 1192 (+8)" the live `game:result` did (verify-1 plan minor 8).
import { useEffect } from "react";
import type { RatingChange } from "@repo/game-core/machine/types";
import { recordRatingResult } from "./ratingResults";

export function SeedRatingResult({ gameRef, ratings }: { gameRef: string; ratings: { w: RatingChange; b: RatingChange } }) {
  useEffect(() => {
    recordRatingResult(gameRef, ratings);
  }, [gameRef, ratings]);
  return null;
}
