// The lesson's narrator line (S7: narrator avatar + `NarrationText`): the intro, the narration of the ply just played,
// the checkpoint prompt, the wrong-move line, the answer or the outro (`lessonView().text`). It is announced
// (`aria-live="polite"`) only when the view says so: paused, at checkpoints and at the end (plan S7 a11y), so autoplay
// does not talk over itself. Universal, no hooks.
export function NarrationText({ initials, text, announce }: { initials: string; text: string; announce: boolean }) {
  return (
    <div className="ls-say">
      <span className="ls-av" data-dark="" aria-hidden="true">
        {initials}
      </span>
      <p key={text} className="ls-fade" aria-live={announce ? "polite" : "off"} data-testid="lesson-text">
        {text}
      </p>
    </div>
  );
}
