// The slim practice note above the game (phase-08 plan S3 layout, boards V3TryGame* `gstrip`): "Legend practice ·
// Saved to your games. The coach reviews it when you finish. · Your games". Desktop and iPad landscape only (the
// panel's side mode); hidden on short viewports (≤ 640 px tall) so the board keeps its room. No hooks, no state.
// One line of running text (label, note, link) that wraps as a paragraph: three columns made the note wrap to three
// lines in the 360 px panel (79 px; plan: a 32 px row), a cut note lost its words (FIX-2, round-2 R2-5).
import Link from "next/link";

export const LEGEND_STRIP_TEXT = "Saved to your games. The coach reviews it when you finish.";

export function LegendPracticeStrip() {
  return (
    <div
      className="min-h-8 flex-none border-b border-cb-border bg-cb-bg px-3.5 py-1.5 text-[0.8125rem] leading-[1.35] vh640:hidden"
      data-g-side=""
      role="note"
      data-testid="legend-practice-strip"
    >
      <span className="g-lbl">Legend practice</span> <span className="g-soft">{LEGEND_STRIP_TEXT}</span>{" "}
      <Link href="/games" prefetch={false} className="tap-target inline-flex min-h-6 items-center whitespace-nowrap font-medium underline underline-offset-3 decoration-current/25 hover:decoration-current">
        Your games
      </Link>
    </div>
  );
}
