"use client";
// fix-r3 (staging 2026-12-04: a rated friend challenge came out casual with nothing saying why): on a game the pair cap
// made casual (`meta.pairCap`, read by the game page), both players get the queue's note once, at the game's start.
// Renders nothing; the toast id keeps it to one per game and tab.
import { useEffect } from "react";
import { notify } from "@/components/ui/toast";
import { PAIR_CAP_NOTE } from "./challenge-copy";

export function PairCapNotice({ gameRef }: { gameRef: string }) {
  useEffect(() => {
    notify.info(PAIR_CAP_NOTE, { id: `paircap:${gameRef}` });
  }, [gameRef]);
  return <span hidden data-testid="game-pair-cap" />;
}
