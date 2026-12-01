// The game's moves (S7 `LessonMoveStrip`, `role=list` "Game moves"): the lesson's plies with the ones played so far in
// full colour, the current one marked (`aria-current="step"`) and the checkpoints flagged. Universal, no hooks.
import { moveLabel } from "@repo/chess-training/lesson/sentence";

export function LessonMoveStrip({ steps, pl }: { steps: readonly { ply: number; san: string; checkpoint: unknown }[]; pl: number }) {
  return (
    <div className="ls-moves ls-side">
      <ol className="ls-moves__list" aria-label="Game moves" data-testid="lesson-moves">
        {steps.map((s) => (
          <li
            key={s.ply}
            data-played={s.ply <= pl ? "" : undefined}
            data-checkpoint={s.checkpoint ? "" : undefined}
            aria-current={s.ply === pl ? "step" : undefined}
          >
            {moveLabel(s.ply, s.san)}
            {s.checkpoint ? <span className="sr-only"> (challenge)</span> : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
