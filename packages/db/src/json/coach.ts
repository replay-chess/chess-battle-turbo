// JSON column registry entries for the coach (phase-07 plan 6.5, data-model §2.6):
//   - coach_messages.sentences   → SentencesV1   (CO-3/CO-4: the verified sentences of a COACH answer; lz4)
//   - coach_messages.fallback    → FallbackV1    (CO-3/CO-4: why the answer fell back, and the engine's line)
//   - coach_messages.annotations → AnnotationsV1 (CO-3/CO-4: the arrows, squares and line "Show on board" draws)
//   - EngineLineV1: the engine-line shape nested in FallbackV1 (and the same fields as the contract's EngineLine).
//     It is not a column of its own, so it carries no `v`: the column document around it (FallbackV1) is versioned.
//
// Each column document carries `v` and a byte cap (6 KB, 1 KB, 1 KB as serialised JSON). Writers use the `build*`
// functions (throw on a bad or oversized value); readers use the tolerant `parse*` functions (never throw: a missing,
// legacy or malformed value reads as null and the caller renders the message without it). The shapes repeat the
// contract's field rules (CT/http/coach.ts) instead of importing them: a stored row must stay readable when the
// HTTP contract grows, and the HTTP contract must not be bound to the storage caps.
import { Sentence } from "@repo/contracts/http/review";
import { z } from "zod";

/** One move in UCI ("e2e4", "e7e8q"). */
const Uci = z.string().regex(/^[a-h][1-8][a-h][1-8][nbrq]?$/);
/** One square ("e4"). */
const Square = z.string().regex(/^[a-h][1-8]$/);
/** A FEN as stored elsewhere (coach_messages.fen, mistakes.fen are VarChar(100)). */
const Fen = z.string().min(1).max(100);
/** One SAN token ("Qd2", "exd8=Q+", "O-O-O#"). */
const San = z.string().min(1).max(10);

/** Byte caps of the column documents (plan 6.5), measured on the serialised JSON. */
// sentences: 12 × ≤ 300 chars of text plus their checks (FIX-3 S2: ≤ 12 × {san, source} each); lz4 in the column.
export const COACH_JSON_MAX_BYTES = { sentences: 10 * 1024, fallback: 1024, annotations: 1024 } as const;
/** At most this many sentences in one answer (plan 6.5). */
export const COACH_SENTENCES_MAX = 12;

const encoder = new TextEncoder();
/** The UTF-8 size of a value's JSON (what Postgres stores in the jsonb column, up to whitespace). */
export function jsonBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}
function capped<T extends z.ZodType>(schema: T, max: number, name: string) {
  return schema.refine((value) => jsonBytes(value) <= max, { message: `${name} exceeds ${max} bytes` });
}

/** The verifier's sources (CT/http/coach.ts COACH_CHECK_SOURCES), restated so a stored row stays readable. */
export const COACH_STORED_CHECK_SOURCES = ["game", "engine", "tool", "whatif"] as const;
/**
 * P3's Sentence plus `c` (FIX-3 S2): the moves the verifier checked in it (`{san, source}`, ≤ 12, the SSE frame's
 * `checks`). Optional: rows written before FIX-3, and stored texts reused without a re-check, have none.
 */
export const CoachStoredSentence = Sentence.extend({
  c: z.array(z.object({ san: z.string().min(1).max(10), source: z.enum(COACH_STORED_CHECK_SOURCES) })).max(12).optional(),
  /**
   * Coach catalogue (prompt version 7): how the sentence was assembled: the claim keys (`k`, ≤ 2) and the connectives
   * (`l` the lead, `j` the joiner), so a replay rebuilds the catalogue and renders it again, and the thread history
   * feeds back keys, never prose. Optional: older rows and connective-only sentences have none.
   */
  a: z
    .object({
      k: z.array(z.string().min(1).max(60)).min(1).max(2),
      l: z.string().min(1).max(80).optional(),
      j: z.string().min(1).max(40).optional(),
      /** Round 7: which claims were said in their short form ("In that line, …"), by position in `k`. */
      s: z.array(z.number().int().min(0).max(1)).min(1).max(2).optional(),
    })
    .optional(),
});
export type CoachStoredSentence = z.infer<typeof CoachStoredSentence>;

export const SentencesV1 = capped(
  z.object({
    v: z.literal(1),
    /** P3's Sentence {t ≤ 400, v}. Only verified sentences are written; `v:false` only for the template engine-line
     *  sentence (plan 6.1). */
    items: z.array(CoachStoredSentence).max(COACH_SENTENCES_MAX),
  }),
  COACH_JSON_MAX_BYTES.sentences,
  "SentencesV1",
);
export type SentencesV1 = z.infer<typeof SentencesV1>;

/** Why an answer fell back to the engine (CT/http/coach.ts FallbackReason, plan 7.1). */
export const COACH_FALLBACK_REASONS = ["unverified", "timeout", "upstream", "refusal", "engine_unavailable", "paused"] as const;
export const CoachFallbackReasonDb = z.enum(COACH_FALLBACK_REASONS);
export type CoachFallbackReasonDb = z.infer<typeof CoachFallbackReasonDb>;

export const EngineLineV1 = z
  .object({
    fen: Fen,
    moveNo: z.number().int().min(1).max(999),
    sideToMove: z.enum(["w", "b"]),
    san: z.array(San).min(1).max(8),
    uci: z.array(Uci).min(1).max(8),
    /** "+2.7", "−0.6", "M3", "−M2" (White's view) */
    evalText: z.string().min(1).max(8),
  })
  .refine((line) => line.san.length === line.uci.length, { message: "san and uci differ in length", path: ["san"] });
export type EngineLineV1 = z.infer<typeof EngineLineV1>;

export const FallbackV1 = capped(
  z.object({
    v: z.literal(1),
    reason: CoachFallbackReasonDb,
    text: z.string().max(300),
    engineLine: EngineLineV1.nullable(),
  }),
  COACH_JSON_MAX_BYTES.fallback,
  "FallbackV1",
);
export type FallbackV1 = z.infer<typeof FallbackV1>;

export const ARROW_TONES = ["pv-1", "pv-2", "neutral", "bad"] as const;

export const AnnotationsV1 = capped(
  z.object({
    v: z.literal(1),
    arrows: z.array(z.object({ from: Square, to: Square, tone: z.enum(ARROW_TONES) })).max(4),
    squares: z.array(Square).max(6),
    line: z
      .object({ fen: Fen, san: z.array(San).max(8), uci: z.array(Uci).max(8) })
      .refine((line) => line.san.length === line.uci.length, { message: "san and uci differ in length", path: ["san"] })
      .nullable(),
  }),
  COACH_JSON_MAX_BYTES.annotations,
  "AnnotationsV1",
);
export type AnnotationsV1 = z.infer<typeof AnnotationsV1>;

/** Validates an answer's sentences before they are written; throws a ZodError on a bad or oversized value. */
export function buildSentences(items: readonly CoachStoredSentence[]): SentencesV1 {
  return SentencesV1.parse({ v: 1, items });
}
/** Tolerant reader: `null` for a missing, legacy or malformed value. Never throws. */
export function parseSentences(value: unknown): SentencesV1 | null {
  const parsed = SentencesV1.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Validates a fallback document before it is written; throws a ZodError on a bad or oversized value. */
export function buildFallback(input: Omit<FallbackV1, "v">): FallbackV1 {
  return FallbackV1.parse({ v: 1, ...input });
}
/** Tolerant reader: `null` for a missing, legacy or malformed value. Never throws. */
export function parseFallback(value: unknown): FallbackV1 | null {
  const parsed = FallbackV1.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Validates an annotations document before it is written; throws a ZodError on a bad or oversized value. */
export function buildAnnotations(input: Omit<AnnotationsV1, "v">): AnnotationsV1 {
  return AnnotationsV1.parse({ v: 1, ...input });
}
/** Tolerant reader: `null` for a missing, legacy or malformed value. Never throws. */
export function parseAnnotations(value: unknown): AnnotationsV1 | null {
  const parsed = AnnotationsV1.safeParse(value);
  return parsed.success ? parsed.data : null;
}
