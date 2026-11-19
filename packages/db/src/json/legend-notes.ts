// JSON column registry entry for `chess_positions."legendNotes"` (phase-08 plan 6.1; data-model §2.6): the authored
// notes on a legend position's continuation, `{v: 1, notes: [{ply, text, verified}]}`, at most 4 KB. Writers validate
// (`buildLegendNotes` throws); readers are lenient (`parseLegendNotes` returns null for a missing or unreadable value).
import { z } from "zod";

/** The serialised size limit of the column (plan 6.1 table). */
export const LEGEND_NOTES_MAX_BYTES = 4096;

export const LegendNoteV1 = z.object({
  /** Absolute ply number in the source game (1 = White's first move). */
  ply: z.number().int().min(1).max(600),
  text: z.string().min(1).max(400),
  /** The note's chess claim was checked against the source game (and the engine where it names a move). */
  verified: z.boolean(),
});
export type LegendNoteV1 = z.infer<typeof LegendNoteV1>;

export const LegendNotesV1 = z
  .object({
    v: z.literal(1),
    notes: z.array(LegendNoteV1).max(40),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<number>();
    for (const n of value.notes) {
      if (seen.has(n.ply)) ctx.addIssue({ code: "custom", message: `duplicate note for ply ${n.ply}` });
      seen.add(n.ply);
    }
    if (new TextEncoder().encode(JSON.stringify(value)).length > LEGEND_NOTES_MAX_BYTES) {
      ctx.addIssue({ code: "custom", message: `legendNotes is over ${LEGEND_NOTES_MAX_BYTES} bytes` });
    }
  });
export type LegendNotesV1 = z.infer<typeof LegendNotesV1>;

/** Validates notes before they are written (throws a ZodError on a bad value). Notes are returned in ply order. */
export function buildLegendNotes(value: unknown): LegendNotesV1 {
  const parsed = LegendNotesV1.parse(value);
  return { v: 1, notes: [...parsed.notes].sort((a, b) => a.ply - b.ply) };
}

/** A stored value, or null when the row holds none or a shape this build cannot read. Never throws. */
export function parseLegendNotes(value: unknown): LegendNotesV1 | null {
  if (value === null || value === undefined) return null;
  const parsed = LegendNotesV1.safeParse(value);
  return parsed.success ? parsed.data : null;
}
