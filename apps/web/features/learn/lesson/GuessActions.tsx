"use client";

// The guess actions (S7 `guess` / `wrong`): Hint (once per checkpoint: a ring on the piece to move) and "Show Me
// Morphy's Move" (the move is played, the checkpoint counts as shown). Keys H and S (LessonPlayer).
import { Lightbulb } from "lucide-react";

export function GuessActions({ canHint, showMeLabel, onHint, onShow }: { canHint: boolean; showMeLabel: string; onHint: () => void; onShow: () => void }) {
  return (
    <div className="ls-guess" data-testid="lesson-guess-actions">
      <button type="button" className="ls-btn-s" onClick={onHint} disabled={!canHint} aria-keyshortcuts="H" data-testid="lesson-hint">
        <Lightbulb aria-hidden="true" size={16} />
        Hint
      </button>
      <button type="button" className="ls-btn-s" onClick={onShow} aria-keyshortcuts="S" data-testid="lesson-show">
        {showMeLabel}
      </button>
    </div>
  );
}
