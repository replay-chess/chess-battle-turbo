// The coach is working (phase-07 plan §4.2.2, §4.2.8): the "C" avatar, the mono status label and a spinner. The
// label is "ANALYSING…", the server's engine label ("Checking Nd5 with the engine") or "Re-checking the answer" after
// a retract. `role="status"` (§12.8): screen readers hear the label once per change, never the spinner.
import { Spinner } from "@/components/ui/spinner";

export const THINKING_LABEL = "ANALYSING…";
export const RECHECKING_LABEL = "Re-checking the answer";

export function ThinkingRow({ label }: { label?: string | null }) {
  return (
    <div className="co-thinking co-fade" role="status" data-testid="coach-thinking">
      <span className="co-av" aria-hidden="true">
        C
      </span>
      <span className="co-thinking__lbl">{label ?? THINKING_LABEL}</span>
      <Spinner size="sm" />
    </div>
  );
}
