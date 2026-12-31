// The runner's opening-line items (phase-08 plan §4 S15, §8.8 "OPENINGS session", D8-10): pure helpers shared by
// OpeningLinesRunner and OpeningLineItem. A drill run in the runner is graded with P5's suggested-grade table (a wrong
// move or "Show the Move" → Again, a clean run → Good) and goes through P5's W1 (the outbox), like every other item.
import type { AttemptIn, SessionPayload, TrainItem } from "@repo/contracts/http/train";
import { requeueAfterAgain, type GradeKey } from "@repo/chess-training/grade";

/** What one finished drill run reports (LineDrill's `DrillResult`). */
export type LineRun = { mistakes: number; hintsUsed: number; timeMs: number };

/** A payload the openings runner plays: an OPENINGS session, or a practice copy of one (all items opening lines). */
export function isOpeningSession(p: Pick<SessionPayload, "kind" | "items">): boolean {
  return p.kind === "openings" || (p.items.length > 0 && p.items.every((it) => it.kind === "opening_line"));
}

/** P5's suggested-grade table for a line: clean → Good; a wrong move or a shown move → Again. */
export function suggestedLineGrade(run: Pick<LineRun, "mistakes" | "hintsUsed">): GradeKey {
  return run.mistakes === 0 && run.hintsUsed === 0 ? "good" : "again";
}

/** The note under the grade bar (S15). */
export function lineGradeNote(run: Pick<LineRun, "mistakes" | "hintsUsed">): string {
  if (run.mistakes === 0 && run.hintsUsed === 0) return "Clean run. Good is suggested.";
  const parts = [
    run.mistakes ? `${run.mistakes} wrong ${run.mistakes === 1 ? "move" : "moves"}` : null,
    run.hintsUsed ? `${run.hintsUsed} shown ${run.hintsUsed === 1 ? "move" : "moves"}` : null,
  ].filter(Boolean);
  return `${parts.join(" and ")}. Again is suggested.`;
}

/** The W1 attempt of a graded line (`wrongMovesUci` stays empty: the drill judged the moves; counts go as flags). */
export function lineAttempt(item: TrainItem, run: LineRun, grade: GradeKey, sessionRef: string, now: Date, clientAttemptId: string): AttemptIn {
  const shown = run.hintsUsed > 0;
  return {
    clientAttemptId,
    sessionRef,
    itemId: item.itemId,
    cardRef: item.cardRef,
    puzzleId: null,
    kind: "opening_line",
    solved: !shown,
    firstTry: run.mistakes === 0 && !shown,
    hintsUsed: Math.min(2, Math.max(0, run.hintsUsed)),
    wrongMovesUci: [],
    solutionShown: shown,
    timeMs: Math.min(3_600_000, Math.max(0, Math.round(run.timeMs))),
    grade,
    suggestedGrade: suggestedLineGrade(run),
    cardReps: item.cardReps,
    reviewedAt: now.toISOString(),
  };
}

/** The list after a grade: an Again on pass 1 of a scheduled item queues its pass-2 copy (the server does the same). */
export function itemsAfterGrade(items: readonly TrainItem[], index: number, grade: GradeKey): { items: TrainItem[]; requeued: boolean } {
  const it = items[index];
  if (!it || grade !== "again" || it.pass !== 1 || it.preview === null) return { items: [...items], requeued: false };
  const r = requeueAfterAgain(items, index, (x) => ({ ...x, preview: x.previewAfterAgain, previewAfterAgain: null }));
  return { items: r.items, requeued: r.requeued };
}

/** Where to resume: the first item neither graded on the server nor waiting in this device's outbox. */
export function lineResumeIndex(payload: Pick<SessionPayload, "items" | "resumeIndex" | "ref">, queued: readonly Pick<AttemptIn, "sessionRef" | "itemId">[]): number {
  const mine = new Set(queued.filter((a) => a.sessionRef === payload.ref && a.itemId).map((a) => a.itemId!));
  let i = Math.min(payload.resumeIndex, payload.items.length);
  while (i < payload.items.length && mine.has(payload.items[i]!.itemId)) i++;
  return i;
}

/** "Line 2 of 3" (pass-2 copies count, as in P5's runner). */
export function lineProgress(index: number, total: number, done: boolean): string {
  return `Line ${Math.min(done ? total : index + 1, Math.max(total, 1))} of ${total}`;
}
