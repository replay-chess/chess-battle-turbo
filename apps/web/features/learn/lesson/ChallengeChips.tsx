// "Challenge 1 / 3" and its three bars (S7; `lessonView().challenge`): a resolved checkpoint is filled, the one being
// guessed half filled, the rest faint. The group is labelled "Challenge 1 of 3" (plan S7 a11y). Universal, no hooks.
export function ChallengeChips({ challenge }: { challenge: { label: string; aria: string; chips: readonly ("done" | "current" | "pending")[] } }) {
  return (
    <div className="ls-chips" role="group" aria-label={challenge.aria} data-testid="lesson-challenge">
      <span className="ls-lbl" aria-hidden="true">
        {challenge.label}
      </span>
      <span className="ls-chips__bars" aria-hidden="true">
        {challenge.chips.map((state, i) => (
          <span key={i} data-state={state} />
        ))}
      </span>
    </div>
  );
}
