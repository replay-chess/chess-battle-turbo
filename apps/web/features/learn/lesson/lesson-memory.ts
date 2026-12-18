// fix-r9 item 3 (checked with the trainer runners): the browser's Back to a lesson replays the router's cached render,
// whose progress is the page's first load, so the player went back to that position (paused at ply 20, Back showed 18).
// The player remembers its state per page render (the run id the server minted for that render) in this tab; a later
// mount of the same render (Back / Forward) continues from it, paused. A reload is a new render: the server's progress.
import type { LessonState } from "@repo/chess-training/lesson/machine";

const memory = new Map<string, LessonState>();

export function rememberLesson(renderRunId: string, state: LessonState): void {
  memory.set(renderRunId, state);
}

export function recallLesson(renderRunId: string): LessonState | null {
  const s = memory.get(renderRunId);
  return s ? { ...s, playing: false } : null;
}
