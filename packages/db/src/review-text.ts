// The one writer of review TEXT (phase-07 plan D16, 6.5, 7.8, 8.8): a typed patch of the text fields of
// player_reviews.content (P3's ReviewContentV1) plus the row's "textStatus", model and "promptVersion" columns.
//
//   reviewTextSql(input)            one statement (Prisma.Sql) for a batch transaction: the analysis worker sends
//                                   `sql.text` / `sql.values` over its driver (fromPrisma), Prisma callers $queryRaw it
//   writeReviewText(db, input)      runs it and maps the outcome
//   applyReviewTextPatch(c, patch)  the TypeScript twin of the SQL merge (personas, the parity test)
//
// What a patch may touch (nothing else in the document changes, so a valid P3 document stays valid):
//   summary (Sentence[] ≤ 4), coachLine (Sentence | null), bestDecision (string ≤ 200 | null), and per key moment,
//   matched by `ply`: ask (a plain string ≤ 300: P3's shape, interface-check §3), why (Sentence[] 1..3) and plan
//   (all five PlanKey chips, ≤ 200 each). `source` is set on every write. Moment plies the stored document does not
//   have are refused (the facts the model saw are the ones we sent, plan 8.8 step 4).
//
// The checks run inside the same statement, under the row lock of the UPDATE, so a concurrent writer cannot slip in
// between the read and the write:
//   * the row exists and already holds a document (P3's template is written by the analysis, never by this file);
//   * prompt version: a stored "promptVersion" newer than the write's is never overwritten (an older worker build
//     finishing late cannot replace text from a newer prompt); the same version may rewrite (retry, regenerate);
//   * the patched document stays within the 8 KB column cap (plan 6.5);
//   * Round 9 clean-up (item 1): the model's READY text always wins. A write that is not READY (the server's COMPOSED
//     text, a gate TEMPLATE, a terminal FALLBACK) never replaces READY text of the same prompt version: compare-and-set
//     on the locked row's status and version, so a server-composed job finishing after (or racing) the model's job
//     leaves READY in place (`ready_kept`). COMPOSED is an interim or fallback state only.
// textStatus READY (the VERIFIED tag) requires source "llm" and every patched Sentence verified (`v:true`); FALLBACK
// is any write where at least one field kept or got template text; TEMPLATE is a templates-only rewrite (the
// breaker or REVIEW_LLM_TEXT=off). player_reviews.model is P3's VarChar(40) while OpenRouter ids can be longer
// (interface-check §6 item 11): the statement stores left(model, 40); coach_messages.model keeps the full id.
import { Prisma } from "#generated";
import { z } from "zod";
import { PlanKey, Sentence, type ReviewContentV1, type ReviewMomentV1 } from "./json/review";
import type { SqlClient } from "./live/types";

/** player_reviews.content cap (plan 6.5), as serialised JSON text. */
export const REVIEW_CONTENT_MAX_BYTES = 8 * 1024;
/** player_reviews.model is VarChar(40) (P3). */
export const REVIEW_MODEL_MAX = 40;

export const ReviewTextMomentPatch = z.strictObject({
  ply: z.number().int().min(0),
  ask: z.string().max(300).optional(),
  why: z.array(Sentence).min(1).max(3).optional(),
  /** all five chips: a record keyed by an enum is exhaustive in zod 4, as in ReviewMomentV1 */
  plan: z.record(PlanKey, z.string().max(200)).optional(),
});
export type ReviewTextMomentPatch = z.infer<typeof ReviewTextMomentPatch>;

export const ReviewTextPatch = z
  .strictObject({
    summary: z.array(Sentence).max(4).optional(),
    coachLine: Sentence.nullable().optional(),
    bestDecision: z.string().max(200).nullable().optional(),
    /** Round 10 (item 12): the phase line recomputed by today's rules with the text (no re-analysis needed). */
    phaseLine: z.string().max(120).optional(),
    moments: z.array(ReviewTextMomentPatch).max(3).optional(),
  })
  .refine((p) => new Set((p.moments ?? []).map((m) => m.ply)).size === (p.moments ?? []).length, {
    message: "a moment ply appears twice",
    path: ["moments"],
  });
export type ReviewTextPatch = z.infer<typeof ReviewTextPatch>;

/** The statuses this writer sets (PENDING is the analysis's, before any document exists). */
// Round 9 follow-up 3: COMPOSED is the server's text built from verified claims (no model): every sentence verified,
// source template. READY stays the model's (the VERIFIED tag); the column is a varchar, no migration.
export const REVIEW_TEXT_WRITE_STATUSES = ["READY", "FALLBACK", "TEMPLATE", "COMPOSED"] as const;
export type ReviewTextWriteStatus = (typeof REVIEW_TEXT_WRITE_STATUSES)[number];

export interface ReviewTextInput {
  gameId: bigint;
  color: "w" | "b";
  /** The prompt version the text was written with (REVIEW_TEXT payload `promptVersion`). */
  promptVersion: number;
  /** The served model id (OpenRouter `response.model`), or null for a templates-only write. Stored as left(…, 40). */
  model: string | null;
  source: "template" | "llm";
  textStatus: ReviewTextWriteStatus;
  patch: ReviewTextPatch;
  /** Business time for "updatedAt"; default the database clock. */
  at?: Date;
}

export type ReviewTextOutcome =
  | { written: true; bytes: number }
  | {
      written: false;
      reason: "missing" | "no_content" | "newer_prompt" | "unknown_moment" | "too_large" | "ready_kept";
      /** the stored promptVersion (newer_prompt) */
      storedPromptVersion?: number | null;
      bytes?: number;
    };

/** Collects every Sentence a patch writes (READY needs all of them verified). */
function patchSentences(patch: ReviewTextPatch): Sentence[] {
  const out: Sentence[] = [...(patch.summary ?? [])];
  if (patch.coachLine) out.push(patch.coachLine);
  for (const m of patch.moments ?? []) out.push(...(m.why ?? []));
  return out;
}

/** Validates an input; throws on a bad patch or an inconsistent status (a programming error, not a data race). */
export function validateReviewTextInput(input: ReviewTextInput): ReviewTextInput {
  const patch = ReviewTextPatch.parse(input.patch);
  if (!Number.isInteger(input.promptVersion) || input.promptVersion < 1 || input.promptVersion > 32_767) {
    throw new RangeError(`promptVersion must be a smallint ≥ 1, got ${input.promptVersion}`);
  }
  if (input.color !== "w" && input.color !== "b") throw new RangeError(`color must be "w" or "b"`);
  if (!REVIEW_TEXT_WRITE_STATUSES.includes(input.textStatus)) throw new RangeError(`textStatus ${input.textStatus}`);
  if (input.textStatus === "READY") {
    if (input.source !== "llm") throw new RangeError("READY text must be model-written (source llm)");
    if (patchSentences(patch).some((s) => !s.v)) throw new RangeError("READY text must have every sentence verified");
  }
  if (input.textStatus === "COMPOSED") {
    if (input.source !== "template") throw new RangeError("COMPOSED text is the server's (source template)");
    if (patchSentences(patch).some((s) => !s.v)) throw new RangeError("COMPOSED text must have every sentence verified");
  }
  if (input.textStatus === "TEMPLATE" && input.source !== "template") {
    throw new RangeError("TEMPLATE text must have source template");
  }
  if (input.source === "llm" && !input.model) throw new RangeError("model-written text needs the served model id");
  return { ...input, patch };
}

/** The per-moment patch objects with only the keys that are set (the SQL merges them with `||`). */
function momentPatches(patch: ReviewTextPatch): { ply: number; patch: Record<string, unknown> }[] {
  return (patch.moments ?? []).map((m) => {
    const p: Record<string, unknown> = {};
    if (m.ask !== undefined) p.ask = m.ask;
    if (m.why !== undefined) p.why = m.why;
    if (m.plan !== undefined) p.plan = m.plan;
    return { ply: m.ply, patch: p };
  });
}

/** The root-level fields of the patch (plus `source`), merged with `||`. */
function rootPatch(source: "template" | "llm", patch: ReviewTextPatch): Record<string, unknown> {
  const p: Record<string, unknown> = { source };
  if (patch.summary !== undefined) p.summary = patch.summary;
  if (patch.coachLine !== undefined) p.coachLine = patch.coachLine;
  if (patch.bestDecision !== undefined) p.bestDecision = patch.bestDecision;
  if (patch.phaseLine !== undefined) p.phaseLine = patch.phaseLine;
  return p;
}

/**
 * The TypeScript twin of the SQL merge: the patched document, or null when a patched ply is not a stored moment.
 * Pure; the input document is not changed.
 */
export function applyReviewTextPatch(
  content: ReviewContentV1,
  patch: ReviewTextPatch,
  source: "template" | "llm",
): ReviewContentV1 | null {
  const plies = new Set(content.moments.map((m) => m.ply));
  if ((patch.moments ?? []).some((m) => !plies.has(m.ply))) return null;
  const byPly = new Map(momentPatches(patch).map((m) => [m.ply, m.patch]));
  const moments: ReviewMomentV1[] = content.moments.map((m) => ({ ...m, ...(byPly.get(m.ply) ?? {}) }) as ReviewMomentV1);
  return { ...content, ...rootPatch(source, patch), moments } as ReviewContentV1;
}

function atSql(at: Date | undefined): Prisma.Sql {
  if (!at) return Prisma.sql`(now() AT TIME ZONE 'UTC')`;
  return Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

/**
 * One statement: lock the row, merge the patch in SQL, apply the checks, write, and report what happened. Returns a
 * single row `{found, hasContent, storedPv, unknownPlies, bytes, written}` (ints and booleans) for
 * `reviewTextOutcome()`.
 */
export function reviewTextSql(raw: ReviewTextInput): Prisma.Sql {
  const input = validateReviewTextInput(raw);
  const root = JSON.stringify(rootPatch(input.source, input.patch));
  const moments = JSON.stringify(momentPatches(input.patch));
  return Prisma.sql`
    WITH cur AS (
      SELECT pr."gameId", pr.color, pr.content, pr."promptVersion", pr."textStatus"
        FROM player_reviews pr
       WHERE pr."gameId" = ${input.gameId}::bigint AND pr.color = ${input.color}
         FOR UPDATE
    ), p AS (
      SELECT x.ply, x.patch FROM jsonb_to_recordset(${moments}::jsonb) AS x(ply int, patch jsonb)
    ), nxt AS (
      SELECT cur."gameId", cur.color,
             (cur.content || ${root}::jsonb || jsonb_build_object('moments', (
                SELECT COALESCE(jsonb_agg(e.m || COALESCE(p.patch, '{}'::jsonb) ORDER BY e.ord), '[]'::jsonb)
                  FROM jsonb_array_elements(cur.content->'moments') WITH ORDINALITY AS e(m, ord)
                  LEFT JOIN p ON p.ply = (e.m->>'ply')::int))) AS content,
             (SELECT count(*) FROM p
               WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(cur.content->'moments') AS s(m)
                                  WHERE (s.m->>'ply')::int = p.ply))::int AS "unknownPlies"
        FROM cur
       WHERE jsonb_typeof(cur.content) = 'object' AND jsonb_typeof(cur.content->'moments') = 'array'
    ), upd AS (
      UPDATE player_reviews pr
         SET content = nxt.content, "textStatus" = ${input.textStatus}, model = left(${input.model}::text, ${REVIEW_MODEL_MAX}::int),
             "promptVersion" = ${input.promptVersion}::smallint, "updatedAt" = ${atSql(input.at)}
        FROM nxt, cur
       WHERE pr."gameId" = nxt."gameId" AND pr.color = nxt.color
         AND (cur."promptVersion" IS NULL OR cur."promptVersion" <= ${input.promptVersion}::smallint)
         AND NOT (${input.textStatus !== "READY"}::boolean AND cur."textStatus" = 'READY'
                  AND cur."promptVersion" IS NOT NULL AND cur."promptVersion" >= ${input.promptVersion}::smallint)
         AND nxt."unknownPlies" = 0
         AND octet_length(nxt.content::text) <= ${REVIEW_CONTENT_MAX_BYTES}::int
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM cur)::int AS found,
           (SELECT count(*) FROM nxt)::int AS "hasContent",
           (SELECT "promptVersion" FROM cur)::int AS "storedPv",
           (SELECT "textStatus" FROM cur)::text AS "storedStatus",
           COALESCE((SELECT "unknownPlies" FROM nxt), 0)::int AS "unknownPlies",
           COALESCE((SELECT octet_length(content::text) FROM nxt), 0)::int AS bytes,
           (SELECT count(*) FROM upd)::int AS written`;
}

/** The row `reviewTextSql` returns (ints may come back as number, bigint or string depending on the driver). */
export interface ReviewTextRow {
  found: unknown;
  hasContent: unknown;
  storedPv: unknown;
  /** The stored "textStatus" before the write (absent in rows of an older statement). */
  storedStatus?: unknown;
  unknownPlies: unknown;
  bytes: unknown;
  written: unknown;
}

const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));

/** Maps the statement's row to an outcome (driver-neutral). */
export function reviewTextOutcome(row: ReviewTextRow, promptVersion: number, textStatus?: ReviewTextWriteStatus): ReviewTextOutcome {
  const bytes = n(row.bytes);
  if (n(row.written) > 0) return { written: true, bytes };
  if (n(row.found) === 0) return { written: false, reason: "missing" };
  if (n(row.hasContent) === 0) return { written: false, reason: "no_content" };
  const stored = row.storedPv === null || row.storedPv === undefined ? null : Number(row.storedPv);
  if (stored !== null && stored > promptVersion) return { written: false, reason: "newer_prompt", storedPromptVersion: stored };
  if (row.storedStatus === "READY" && stored !== null && stored >= promptVersion && textStatus !== "READY") return { written: false, reason: "ready_kept" };
  if (n(row.unknownPlies) > 0) return { written: false, reason: "unknown_moment" };
  return { written: false, reason: "too_large", bytes };
}

/** Writes review text for one member side (see the file header for the checks). */
export async function writeReviewText(db: SqlClient, input: ReviewTextInput): Promise<ReviewTextOutcome> {
  const rows = await db.$queryRaw<ReviewTextRow[]>(reviewTextSql(input));
  return reviewTextOutcome(rows[0]!, input.promptVersion, input.textStatus);
}
