// The game's moves (S7 `LessonMoveStrip`, `role=list` "Game moves"): the lesson's plies up to the current one, the
// current one marked (`aria-current="step"`) and the checkpoints flagged. Universal, no hooks.
//
// Only the plies already on the board are rendered. The board design drew the moves still to come in faint ink, which
// printed the challenge answers ("13.Rxd7◆ … 16.Qb8+◆ … 17.Rd8#◆") beside "What did Morphy play?" (staging pass 8-9-11
// M5). The lesson payload itself carries the whole line (plan D8-14: lesson content ships whole, the player needs it to
// autoplay); what the member can read before guessing is the board and these plies, never the next ones.
import { moveLabel } from "@repo/chess-training/lesson/sentence";

export function LessonMoveStrip({ steps, pl }: { steps: readonly { ply: number; san: string; checkpoint: unknown }[]; pl: number }) {
  const played = steps.filter((s) => s.ply <= pl);
  return (
    <div className="ls-moves ls-side" hidden={played.length === 0 ? true : undefined}>
      <ol className="ls-moves__list" aria-label="Game moves" data-testid="lesson-moves">
        {played.map((s) => (
          <li key={s.ply} data-checkpoint={s.checkpoint ? "" : undefined} aria-current={s.ply === pl ? "step" : undefined}>
            {moveLabel(s.ply, s.san)}
            {s.checkpoint ? <span className="sr-only"> (challenge)</span> : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
