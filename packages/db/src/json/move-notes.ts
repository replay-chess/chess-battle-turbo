// JSON column registry entry for `openings."moveNotes"` (phase-08 plan 6.1, 6.4 J8; data-model §2.6): one teaching
// sentence per ply of the opening's drill line (`drillLine`, else `pgn`), `{v: 1, notes: ["1.e4 takes the centre…", …]}`,
// each ≤ 200 characters, the whole value ≤ 4 KB. The alignment with the line (`notes.length` = plies) is checked by
// the writer (WEB/scripts/openings/enrich.ts) because the line lives in another column; `buildMoveNotes(value, plies)`
// enforces it when the caller passes the ply count.
import { z } from "zod";

export const MOVE_NOTES_MAX_BYTES = 4096;
export const MOVE_NOTE_MAX_CHARS = 200;

export const MoveNotesV1 = z
  .object({
    v: z.literal(1),
    notes: z.array(z.string().min(1).max(MOVE_NOTE_MAX_CHARS)).min(1).max(60),
  })
  .superRefine((value, ctx) => {
    if (new TextEncoder().encode(JSON.stringify(value)).length > MOVE_NOTES_MAX_BYTES) {
      ctx.addIssue({ code: "custom", message: `moveNotes is over ${MOVE_NOTES_MAX_BYTES} bytes` });
    }
  });
export type MoveNotesV1 = z.infer<typeof MoveNotesV1>;

/** Validates notes before they are written; with `plies`, the notes must cover the line exactly (one per ply). */
export function buildMoveNotes(value: unknown, plies?: number): MoveNotesV1 {
  const parsed = MoveNotesV1.parse(value);
  if (plies !== undefined && parsed.notes.length !== plies) {
    throw new Error(`MoveNotesV1: ${parsed.notes.length} notes for a ${plies}-ply line (one note per ply)`);
  }
  return parsed;
}

/** A stored value, or null when the row holds none or a shape this build cannot read. Never throws. */
export function parseMoveNotes(value: unknown): MoveNotesV1 | null {
  if (value === null || value === undefined) return null;
  const parsed = MoveNotesV1.safeParse(value);
  return parsed.success ? parsed.data : null;
}
