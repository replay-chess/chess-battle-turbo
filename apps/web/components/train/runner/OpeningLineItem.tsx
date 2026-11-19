"use client";

/**
 * OpeningLineItem (phase-08 plan §4 S15, derived from `V3LearnOpenings` + `V3BankSession`): one OPENING_LINE item of
 * the Train runner. WP-4's `LineDrill` (`surface="runner"`) plays the line from the item's drill script (the session
 * payload carries it: no request); its parts go into P5's trainer frame (`BoardStage`, trainer aside width, label bars).
 * The panel shows "Opening line · Italian Game · C50", the drill's progress and idea, and after completion P5's grade bar
 * with the suggested grade (a wrong move or "Show the Move" → Again, a clean run → Good) and the item's real intervals.
 * The grade is handed to the session (`onGrade`), which writes it to the outbox (W1) like every other item.
 */
import type { TrainItem } from "@repo/contracts/http/train";
import type { GradeKey } from "@repo/chess-training/grade";
import { LineDrill } from "@/components/learn/LineDrill";
import { BoardStage } from "@/components/layout/BoardStage";
import { ScrollRegion } from "@/components/layout/ScrollRegion";
import { GradeBar } from "./GradeBar";
import { lineGradeNote, suggestedLineGrade, type LineRun } from "./opening-line";

export type OpeningLineItemProps = {
  item: TrainItem;
  /** "Line 1 of 3". */
  progress: string;
  /** The item was graded on this device and the session moves on (the board stays still meanwhile). */
  onGrade: (grade: GradeKey, run: LineRun) => void;
  /** The finished run (null while drilling); the session keeps it for its keys (1–4, Enter). */
  onRun?: (run: LineRun | null) => void;
};

export function OpeningLineItem({ item, progress, onGrade, onRun }: OpeningLineItemProps) {
  const drill = item.opening!;
  return (
    <LineDrill
      drill={drill}
      surface="runner"
      onComplete={(r) => onRun?.(r)}
      completion={(ctx) => ({
        body: (
          <>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0 text-cb-good">
              <path d="M20 6 9 17l-5-5" />
            </svg>
            <span data-testid="opening-line-complete">Line complete.</span>
          </>
        ),
        actions: <GradeBar preview={item.preview} suggested={suggestedLineGrade(ctx.result)} note={lineGradeNote(ctx.result)} onGrade={(g) => onGrade(g, ctx.result)} />,
      })}
      layout={(parts) => (
        <div className="contents" data-testid="opening-line-item" data-item={item.itemId} data-state={parts.state.startsWith("complete") ? "complete" : parts.state}>
          <BoardStage
            label="Opening line board"
            asideWidth="trainer"
            bars="labels"
            top={parts.top}
            bottom={parts.bottom}
            board={parts.board}
            footer={<div className="flex w-full flex-col items-stretch gap-2 px-3">{parts.actions}</div>}
            aside={
              <div className="flex h-full min-h-0 w-full flex-col border border-cb-border bg-cb-surface" data-testid="opening-line-panel">
                <header className="flex flex-col gap-1 border-b border-cb-border p-3.5 tabbar:gap-0.5 tabbar:px-4 tabbar:py-2.5">
                  <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase" data-testid="opening-line-progress">
                    {progress}
                  </span>
                  <h2 className="m-0 font-serif text-[1.75rem] leading-[1.15] font-normal tabbar:text-[1.375rem]" data-testid="opening-line-title">
                    {drill.name}
                  </h2>
                  <span className="font-mono text-xs text-cb-text-soft" data-testid="opening-line-source">
                    {item.sourceLabel}
                  </span>
                </header>
                <ScrollRegion label="Opening line" className="flex-1 p-3.5 tabbar:px-4 tabbar:py-2.5">
                  {parts.panel}
                </ScrollRegion>
                <div className="flex-none border-t border-cb-border p-2.5" data-rc-side-only="">
                  {parts.actions}
                </div>
              </div>
            }
          />
        </div>
      )}
    />
  );
}
