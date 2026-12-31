// The phone starter (phase-07 plan §4.2.2, §4.2.8; V3iPhoneCoach, V3AndroidCoach): the coach's first message (from
// `plyView.starter`, built by PKG/chess-analysis/src/coach/starter.ts with the opponent's name from the database) and
// the suggested questions as full-width rows. While it shows, the footer's chip row hides (`data-starter`).
import type { CoachSuggestion } from "@repo/contracts/http/coach";
import { SanText } from "@/components/coach/SanText";
import { SuggestedQuestions } from "./SuggestedQuestions";

const DEFAULT_LEAD = "Ask me why, pick a question, or play a move on the board to ask “what if”. Every answer is checked against the engine before you see it.";

export function CoachStarter({
  sentences,
  suggestions,
  disabled,
  onPick,
}: {
  sentences: readonly string[];
  suggestions: readonly CoachSuggestion[];
  disabled: boolean;
  onPick: (s: CoachSuggestion, index: number) => void;
}) {
  const [first, ...rest] = sentences;
  return (
    <div className="co-starter co-fade" data-testid="coach-starter">
      <div className="co-coach">
        <span className="co-av" aria-hidden="true">
          C
        </span>
        <div className="co-coach__body gap-1.5">
          {first ? (
            <p className="co-coach__text">
              <SanText text={first} />
            </p>
          ) : null}
          <p className="co-coach__text co-soft">{rest.length > 0 ? rest.join(" ") : DEFAULT_LEAD}</p>
        </div>
      </div>
      <SuggestedQuestions suggestions={suggestions} disabled={disabled} onPick={onPick} layout="rows" />
    </div>
  );
}
