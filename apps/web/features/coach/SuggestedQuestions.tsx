// The suggested questions (phase-07 plan §4.2.2, §8.7): at most 4 server-built chips (`plyView.suggestions`). In the
// footer they are a horizontally scrolling row of DS chips (`role="group" aria-label="Suggested questions"`); in the
// phone starter they are full-width rows with an arrow (V3iPhoneCoach). Keys 1–4 send them (useCoachKeys). Disabled
// while the coach is busy, limited, offline or in the paywall. Moves in a label are set in Geist Mono (SanText, §4.2.8).
import { ArrowRight } from "lucide-react";
import type { CoachSuggestion } from "@repo/contracts/http/coach";
import { SanText } from "@/components/coach/SanText";

export function SuggestedQuestions({
  suggestions,
  disabled,
  onPick,
  layout = "chips",
}: {
  suggestions: readonly CoachSuggestion[];
  disabled: boolean;
  onPick: (s: CoachSuggestion, index: number) => void;
  layout?: "chips" | "rows";
}) {
  if (suggestions.length === 0) return null;
  if (layout === "rows") {
    return (
      <div role="group" aria-labelledby="co-sq-h" className="co-rows" data-testid="coach-starter-questions">
        <span id="co-sq-h" className="co-lbl mb-1.5">
          Suggested questions
        </span>
        {suggestions.map((s, i) => (
          <button
            key={s.key}
            type="button"
            className="co-row"
            disabled={disabled}
            onClick={() => onPick(s, i)}
            data-testid={`coach-starter-question-${i}`}
            data-key={s.key}
          >
            <span className="min-w-0 flex-1">
              <SanText text={s.label} />
            </span>
            <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
          </button>
        ))}
      </div>
    );
  }
  return (
    // A disabled row still scrolls sideways: it is then a tab stop itself (axe scrollable-region-focusable).
    <div role="group" aria-label="Suggested questions" className="co-chips" tabIndex={disabled ? 0 : undefined} data-testid="coach-chips">
      {suggestions.map((s, i) => (
        // An action chip: the DS chip's look (coach.css `.co-chip`), not the kit's two-state toggle (no aria-pressed,
        // no "on" state after a press, and none of the toggle primitives in the coach's bundle).
        <button key={s.key} type="button" className="co-chip" disabled={disabled} onClick={() => onPick(s, i)} data-testid={`coach-chip-${i}`} data-key={s.key}>
          <SanText text={s.label} />
        </button>
      ))}
    </div>
  );
}
