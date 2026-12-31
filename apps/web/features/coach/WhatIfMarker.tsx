// The what-if move on the board (phase-07 plan §4.2.2, §4.2.4): the board does not keep the move; it draws the arrow
// (tone `neutral`, boardOverlay.ts) until the next question, and the member's bar names the move with "Back to
// position", which clears it. Shown in place of the hint "Play a move to ask “What if…?”".
import { Button } from "@/components/ui/button";
import { SanText } from "@/components/coach/SanText";

export function WhatIfMarker({ question, onClear }: { question: string; onClear: (() => void) | null }) {
  return (
    <span className="co-whatif" data-testid="coach-whatif">
      <span className="co-pbar__hint">
        <SanText text={question} />
      </span>
      {onClear ? (
        <Button variant="text" size="sm" onClick={onClear} data-testid="coach-whatif-clear">
          Back to position
        </Button>
      ) : null}
    </span>
  );
}
