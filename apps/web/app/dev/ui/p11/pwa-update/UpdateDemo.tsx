"use client";

// The V3PwaUpdate states over the real app shell (demo user): the card's buttons move between states as on the board
// (Refresh → refreshing, Later → later, the "Update ready" button → ready); `in_game` shows the game panel's chip.
import { useState } from "react";
import "@/features/game/screen/game.css";
import { UpdateCard, UPDATE_COPY, type UpdateCardState } from "@/components/system/UpdateCard";

export type UpdateDemoState = UpdateCardState | "in_game";

export function UpdateDemo({ initial }: { initial: UpdateDemoState }) {
  const [state, setState] = useState<UpdateDemoState>(initial);
  if (state === "in_game") {
    return (
      <div className="fixed top-4 right-6 z-(--cb-z-popover) flex w-[360px] max-w-[calc(100vw-32px)] justify-end narrow:w-[300px] vh620:top-2 vh620:right-4">
        <div className="g-chips p-0">
          <span className="g-chip" role="status" data-testid="chip-update">
            {UPDATE_COPY.inGame}
          </span>
        </div>
      </div>
    );
  }
  return (
    <UpdateCard
      state={state}
      onRefresh={() => setState("refreshing")}
      onLater={() => setState("later")}
      onReopen={() => setState("ready")}
    />
  );
}
