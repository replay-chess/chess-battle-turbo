// "Explain this move" (phase-07 plan §4.2.2, §4.2.8; V3CoachExplain): shown with `explain=1` when the move at `ply`
// has a review label. The member's move with its badge ("19.Qd2 · Miss · from your review"), one line on what happens,
// and the primary "Explain 19.Qd2" (kind `explain`; a stored explanation streams back with `meta.model: "stored"`).
// The card hides once the question is sent.
import type { PlyView } from "@repo/contracts/http/coach";
import { Button } from "@/components/ui/button";
import { QualityBadge } from "@/features/review/components/QualityBadge";
import type { JudgementKey } from "@/features/review/model";

const JUDGEMENTS: readonly JudgementKey[] = [
  "brilliant",
  "great",
  "best",
  "excellent",
  "good",
  "book",
  "forced",
  "interesting",
  "inaccuracy",
  "mistake",
  "miss",
  "blunder",
];

/** `plyView.explain.judgement` is the review's key, upper case from buildPlyView ("MISS"); the badge wants "miss". */
export function judgementKey(judgement: string): JudgementKey | null {
  const k = judgement.toLowerCase() as JudgementKey;
  return JUDGEMENTS.includes(k) ? k : null;
}

export function ExplainCard({
  explain,
  disabled,
  onExplain,
}: {
  explain: NonNullable<PlyView["explain"]>;
  disabled: boolean;
  onExplain: () => void;
}) {
  const key = judgementKey(explain.judgement);
  // `san` is the numbered move text ("19.Qd2", "18…Bg3"; ply-view.ts `plyText`).
  const move = explain.san;
  return (
    <section className="co-card co-fade" aria-labelledby="co-explain-h" data-testid="coach-explain-card">
      <span id="co-explain-h" className="co-lbl">
        Explain this move
      </span>
      <div className="flex items-center gap-2">
        {key ? <QualityBadge q={key} size={22} /> : null}
        <span>
          <span className="co-mono" translate="no">
            {move}
          </span>{" "}
          · {explain.label} · from your review
        </span>
      </div>
      <p className="m-0 text-sm co-soft">The coach will explain why this move was marked, using the engine’s line.</p>
      <Button variant="primary" size="lg" onClick={onExplain} disabled={disabled} data-testid="coach-explain">
        Explain <span className="co-mono" translate="no">{move}</span>
      </Button>
    </section>
  );
}
