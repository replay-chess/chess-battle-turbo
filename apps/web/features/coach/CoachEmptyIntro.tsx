// The empty conversation on desktop and iPad landscape (phase-07 plan §4.2.2, §4.2.8; V3CoachSuggested): a heading and
// one paragraph. The general thread names its subject instead of a position (§4.3).
export function CoachEmptyIntro({ scope }: { scope: "game" | "general" }) {
  return (
    <div className="co-intro co-fade" data-testid="coach-empty-intro">
      <p className="co-intro__h">
        {scope === "game" ? "What would you like to know about this position?" : "What would you like to know about your games?"}
      </p>
      <p className="m-0 co-soft">
        Ask in your own words, pick a question below, or play a move on the board to ask “what if”. Every answer is checked
        against the engine before you see it.
      </p>
    </div>
  );
}
