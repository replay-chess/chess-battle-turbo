// JSON column registry entry for `lesson_progress.checkpoints` (phase-08 plan 6.1, 8.7; data-model §2.6): how the
// member solved each checkpoint of the current run, keyed by the checkpoint's ply,
// `{"25": "first_try", "31": "hint", "33": "first_try"}`, at most 500 bytes. No `v` key: the value is a flat map
// (the plan's shape), and a ply key can never be "v". Writers validate; readers are lenient.
import { z } from "zod";

export const LESSON_CHECKPOINTS_MAX_BYTES = 500;

/** first_try: right on the first try · after_wrong: right after a wrong move (costs nothing) · hint · shown. */
export const CHECKPOINT_RESULTS = ["first_try", "after_wrong", "hint", "shown"] as const;
export const CheckpointResult = z.enum(CHECKPOINT_RESULTS);
export type CheckpointResult = z.infer<typeof CheckpointResult>;

const PlyKey = z.string().regex(/^[1-9]\d{0,2}$/, "a ply number 1–999");

export const LessonCheckpointsV1 = z.record(PlyKey, CheckpointResult).superRefine((value, ctx) => {
  if (Object.keys(value).length > 20) ctx.addIssue({ code: "custom", message: "more than 20 checkpoints" });
  if (new TextEncoder().encode(JSON.stringify(value)).length > LESSON_CHECKPOINTS_MAX_BYTES) {
    ctx.addIssue({ code: "custom", message: `checkpoints is over ${LESSON_CHECKPOINTS_MAX_BYTES} bytes` });
  }
});
export type LessonCheckpointsV1 = z.infer<typeof LessonCheckpointsV1>;

/** Validates before a write (throws a ZodError on a bad value). Keys come back in ply order. */
export function buildLessonCheckpoints(value: unknown): LessonCheckpointsV1 {
  const parsed = LessonCheckpointsV1.parse(value);
  const out: LessonCheckpointsV1 = {};
  for (const k of Object.keys(parsed).sort((a, b) => Number(a) - Number(b))) out[k] = parsed[k]!;
  return out;
}

/** A stored value, or null when missing or unreadable (the run is then treated as having no answers yet). */
export function parseLessonCheckpoints(value: unknown): LessonCheckpointsV1 | null {
  if (value === null || value === undefined) return null;
  const parsed = LessonCheckpointsV1.safeParse(value);
  return parsed.success ? parsed.data : null;
}
