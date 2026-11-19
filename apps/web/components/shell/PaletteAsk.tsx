"use client";

// The ⌘K palette's Ask mode (phase-07 plan §4.4, §5.5; V3CommandPalette `ask`): Back to Search, the "Ask the coach"
// tag and the question, the Suggested chips (CO-8 `qk.coach.suggestions("general")`, prefetched when the palette
// opened; the static chips while it has not answered) and the primary Ask. Loaded on the first Tab (next/dynamic in
// CommandPalette), so no page pays for it on first load. Enter asks, Shift+Tab from the panel goes back, Esc closes the
// palette (the dialog's own). Asking only navigates: the coach screen sends the question once (§5.5).
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { coachSuggestionsQuery } from "@/lib/api/queries/coach";
import { askChips, askQuestion, PALETTE_ASK_COPY } from "@/lib/shell/palette";

const CHIP =
  "inline-flex min-h-11 max-w-full items-center border border-cb-border bg-cb-surface px-3 text-left text-ui text-cb-text hover:bg-cb-fill focus-visible:-outline-offset-2";

export function PaletteAsk({
  query,
  online,
  demo = false,
  onBack,
  onAsk,
}: {
  query: string;
  online: boolean;
  demo?: boolean;
  onBack: () => void;
  /** `suggested`: a chip was picked (telemetry); the question is its label. */
  onAsk: (question: string, suggested: boolean) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const suggestions = useQuery({ ...coachSuggestionsQuery(), enabled: online && !demo });
  const chips = askChips(online ? suggestions.data?.suggestions : null);
  const question = askQuestion(query);

  // Focus the panel when it opens, so Enter asks and Shift+Tab goes back.
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="group"
      aria-label={PALETTE_ASK_COPY.tag}
      data-testid="palette-ask-panel"
      className="flex min-h-0 flex-1 flex-col outline-none"
      onKeyDown={(e) => {
        if (e.key === "Tab" && e.shiftKey && (e.target === rootRef.current || (e.target as HTMLElement).dataset.paletteBack !== undefined)) {
          e.preventDefault();
          onBack();
          return;
        }
        if (e.key === "Enter" && e.target === rootRef.current) {
          e.preventDefault();
          onAsk(question, false);
        }
      }}
    >
      <div className="flex items-center gap-2.5 border-b border-cb-border pl-1 pr-2">
        <button
          type="button"
          onClick={onBack}
          aria-label={PALETTE_ASK_COPY.back}
          data-palette-back=""
          data-testid="palette-ask-back"
          className="inline-flex size-11 shrink-0 items-center justify-center text-cb-text hover:bg-cb-fill focus-visible:-outline-offset-2"
        >
          <ChevronLeft aria-hidden="true" size={16} />
        </button>
        <span className="shrink-0 border border-cb-border px-2 py-0.5 font-mono text-[0.6875rem] uppercase tracking-[0.08em] text-cb-text-soft">
          {PALETTE_ASK_COPY.tag}
        </span>
        <span className="flex min-h-14 min-w-0 flex-1 items-center truncate text-base text-cb-text" data-testid="palette-ask-question">
          {question}
        </span>
      </div>
      <div className="flex flex-col gap-3 p-4">
        <span className="text-overline">{PALETTE_ASK_COPY.suggested}</span>
        <div className="flex flex-wrap gap-2">
          {chips.map((chip, i) => (
            <button key={chip} type="button" className={CHIP} onClick={() => onAsk(chip, true)} data-testid={`palette-ask-chip-${i}`}>
              <span className="truncate">{chip}</span>
            </button>
          ))}
        </div>
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => onAsk(question, false)} data-testid="palette-ask-submit">
            Ask
          </Button>
        </div>
      </div>
    </div>
  );
}
