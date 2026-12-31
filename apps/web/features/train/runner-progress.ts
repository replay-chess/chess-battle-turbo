// fix-r9 item 3 (staging c2ef30cd: on /train/puzzles a failed puzzle graded Again, then the sidebar's Weakness Profile,
// then the browser's Back: the runner showed the session as first loaded, "Rating 1743 · Streak 5" and puzzle 1
// unanswered, while the server had 1728 / streak 0; 5 of 5 cycles). Back and Forward replay the router's cached render
// of the runner, whose payload is the session as the server sent it on the first load. The runner records where this
// tab got to in each session (the items with their local re-queues, the current index, the streak, the rating, the
// cap) and a later mount in the same tab starts from that when it is ahead of the payload it was given. A full load
// starts afresh from the server (this module's memory is the tab's, and the server then has every graded attempt).
import type { PuzzleRatingState, SessionPayload, TrainItem } from "@repo/contracts/http/train";

export type RunnerProgress = {
  items: TrainItem[];
  index: number;
  solveStreak: number;
  rating: PuzzleRatingState | null;
  capRemaining: number | null;
};

const progress = new Map<string, RunnerProgress>();

export function noteRunnerProgress(sessionRef: string, p: RunnerProgress): void {
  progress.set(sessionRef, p);
}

export function forgetRunnerProgress(): void {
  progress.clear();
}

/** The payload to start from: this tab's progress in the session when it is ahead of `payload`, else `payload`. */
export function withRunnerProgress(payload: SessionPayload): SessionPayload {
  const p = progress.get(payload.ref);
  if (!p || p.index <= payload.resumeIndex) return payload;
  return {
    ...payload,
    items: p.items,
    resumeIndex: p.index,
    header: { ...payload.header, solveStreak: p.solveStreak, rating: p.rating },
    capRemaining: p.capRemaining,
  };
}
