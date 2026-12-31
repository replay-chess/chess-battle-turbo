"use client";

// "Update ready · installs after this game" (phase-11 plan S23 `in_game`; board V3PwaUpdate). Mounted in P2's
// features/game/screen/InGameChips.tsx with its other status chips: in flow at the top of the panel, never over the
// board or the clocks, never focusable. Shown only while an update waits for this tab's live game.
import { useUpdate } from "@/lib/pwa/useUpdate";
import { UPDATE_COPY } from "./UpdateCard";

export function UpdateChip({ wrap = false }: { wrap?: boolean }) {
  const { state } = useUpdate();
  if (state.phase !== "in_game") return null;
  const chip = (
    <span className="g-chip" role="status" data-testid="chip-update">
      {UPDATE_COPY.inGame}
    </span>
  );
  // `wrap`: the only chip, so it brings the chips row itself.
  return wrap ? <div className="g-chips">{chip}</div> : chip;
}
