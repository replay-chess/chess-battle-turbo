// P8 drift guards between the HTTP contracts (CT/http/learn.ts, zod) and the pure domain the client runs
// (TRN/lesson/machine.ts, no zod): the events the lesson player queues are exactly the events LRN-2 accepts
// (WP-T's request). Compile-time equality, plus one runtime round trip so the file is a real test.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { z } from "zod";
import type { LessonEvent as TrnLessonEvent } from "@repo/chess-training/lesson/machine";
import type { CheckpointResult as TrnCheckpointResult } from "@repo/chess-training/lesson/stars";
import { LESSON_FROM } from "@repo/analytics/events/learn";
import { LESSON_ENTRIES, LessonEvent, type CheckpointResult } from "@repo/contracts/http/learn";

/** Mutual assignability (each union member of one is a member of the other). */
type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameEvents: Equal<z.infer<typeof LessonEvent>, TrnLessonEvent> = true;
const sameResults: Equal<CheckpointResult, TrnCheckpointResult> = true;

test("the lesson player's events parse as LRN-2 events, kind for kind", () => {
  assert.equal(sameEvents && sameResults, true);
  const events: TrnLessonEvent[] = [
    { type: "start", seq: 1, resume: false, contentVersion: 1 },
    { type: "checkpoint", seq: 2, ply: 25, result: "first_try" },
    { type: "position", seq: 3, ply: 30 },
    { type: "complete", seq: 4, hints: 1, shown: 0, firstTry: 2, durationMs: 300_000 },
  ];
  for (const e of events) assert.deepEqual(LessonEvent.parse(e), e);
});

test("the entries LRN-2 accepts in `from` are the analytics entries (native N4)", () => {
  assert.deepEqual([...LESSON_ENTRIES], [...LESSON_FROM]);
});
