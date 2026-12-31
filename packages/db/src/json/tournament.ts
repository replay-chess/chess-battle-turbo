// JSON column registry entries of M12 (phase-12 plan 6.8, data-model §2.6):
//
//   tournaments.scoring         ScoringV1 { v: 1, win: 2, draw: 1, fire, earlyDrawPly: 0..40 }   (≤ 100 B)
//     Written by ADM-8b create with the defaults only (not editable in the UI; the column default is the same
//     document). Read by the scoring clause of the finish statement (plan 8.1, `scoring->>'earlyDrawPly'` in SQL) and
//     by DOM/tournaments/scoring.ts.
//   tournaments.finalStandings  FinalStandingsV1 { v: 1, frozenAt, rows ≤ 256 }        (≈ 48 KB real, ≤ 116 KB worst)
//     Written once by INT-11b finalize in the D12-13 order (score DESC, gamesPlayed, joinOrder); read by TOU-11
//     (results need no recompute). A row whose member deleted the account (P10 C3: userId SET NULL) keeps its
//     displayName snapshot and has userRef / username null. Never an email, never a token.
//
// Writers validate (`build*`, throws); readers are tolerant (`parse*`, null for a legacy or malformed value).
import { z } from "zod";

// ── tournaments.scoring ─────────────────────────────────────────────────────────────────────────────────────────

/** The serialised size the writer refuses to exceed (the default document is 61 B). */
export const SCORING_MAX_BYTES = 100;

export const ScoringV1 = z.strictObject({
  v: z.literal(1),
  /** points for a win before the fire doubling (Lichess arena base) */
  win: z.literal(2),
  /** points for a draw before the fire doubling */
  draw: z.literal(1),
  /** two wins in a row put the player on fire: each result is doubled until they fail to win */
  fire: z.boolean(),
  /** a draw before this ply (counted from the game's start position) scores nothing; 20 = 10 moves each */
  earlyDrawPly: z.number().int().min(0).max(40),
});
export type ScoringV1 = z.infer<typeof ScoringV1>;

/** The column default of tournaments.scoring (migration M12), as a document. */
export const DEFAULT_SCORING: ScoringV1 = Object.freeze({ v: 1, win: 2, draw: 1, fire: true, earlyDrawPly: 20 }) as ScoringV1;

/** Writer side: validates and enforces the size cap. Throws on a bad document. */
export function buildScoring(doc: unknown = DEFAULT_SCORING): ScoringV1 {
  const parsed = ScoringV1.parse(doc);
  const size = Buffer.byteLength(JSON.stringify(parsed), "utf8");
  if (size > SCORING_MAX_BYTES) throw new Error(`ScoringV1 is ${size} B (> ${SCORING_MAX_BYTES})`);
  return parsed;
}

/** Reader side: the document, or null for a value that is not a valid v1 document. Never throws. */
export function parseScoring(raw: unknown): ScoringV1 | null {
  const r = ScoringV1.safeParse(raw);
  return r.success ? r.data : null;
}

/** Reader for code that must score: the stored document, else the defaults (a legacy or damaged row still scores). */
export function scoringOrDefault(raw: unknown): ScoringV1 {
  return parseScoring(raw) ?? { ...DEFAULT_SCORING };
}

// ── tournaments.finalStandings ──────────────────────────────────────────────────────────────────────────────────

/** Rows frozen at finalize; equals the largest arena the admin can create (O12-11, TOURNAMENT_MAX_PLAYERS ≤ 256). */
export const FINAL_STANDINGS_MAX_ROWS = 256;
/**
 * The largest serialised row the schema below allows: rank 256, a 40-character userRef, a 20-character username, and a
 * displayName (40) and initials (3) whose every UTF-16 unit serialises to 6 bytes (a control character or a lone
 * surrogate is written as `\uXXXX`; a CJK character is 3 bytes, a surrogate pair 4 bytes for 2 units), the largest
 * rating and counters. Measured, not estimated: 465 B.
 */
export const FINAL_STANDINGS_WORST_ROW_BYTES = Buffer.byteLength(
  JSON.stringify({
    rank: 256,
    userRef: "c".repeat(40),
    username: "u".repeat(20),
    displayName: "\u0001".repeat(40),
    initials: "\u0001".repeat(3),
    rating: 4000,
    games: 32_767,
    score: 32_767,
    w: 32_767,
    d: 32_767,
    l: 32_767,
    fire: false,
  }),
  "utf8",
);
/**
 * The serialised size the writer refuses to exceed: the worst case the schema allows (256 rows at
 * FINAL_STANDINGS_WORST_ROW_BYTES, their commas, and the envelope with the longest `frozenAt`), ≈ 116 KB. Every
 * schema-valid document fits, so a finalize can never fail on size (verify-1 correctness finding 2: a 256-player arena
 * with long multi-byte names was refused at the old 64 KB cap on every attempt, so it stayed ACTIVE forever). A real
 * 256-player arena measures ≈ 48 KB (p12-json.test.ts); the plan's 40 KB table entry (6.8) was an estimate. The cap
 * only catches a future schema change that would let rows grow unbounded.
 */
export const FINAL_STANDINGS_MAX_BYTES =
  Buffer.byteLength(JSON.stringify({ v: 1, frozenAt: "2026-12-31T23:59:59.999+00:00", rows: [] }), "utf8") +
  FINAL_STANDINGS_MAX_ROWS * (FINAL_STANDINGS_WORST_ROW_BYTES + 1);

const SmallCount = z.number().int().min(0).max(32_767);

export const FinalStandingsRowV1 = z.strictObject({
  /** 1-based, the D12-13 order */
  rank: z.number().int().min(1).max(FINAL_STANDINGS_MAX_ROWS),
  /** users.referenceId; null once the member deleted the account */
  userRef: z.string().min(1).max(40).nullable(),
  /** P10's handle; null for a deleted member or a member without one */
  username: z.string().regex(/^[A-Za-z0-9_]{3,20}$/).nullable(),
  /** tournament_participants."displayName" snapshot ("Deleted player" after an account deletion) */
  displayName: z.string().min(1).max(40),
  /** avatar fallback, e.g. "VB" */
  initials: z.string().min(1).max(3),
  /** ratingAtJoin; null when the member had no rating in the arena's pool */
  rating: z.number().int().min(0).max(4000).nullable(),
  games: SmallCount,
  score: SmallCount,
  w: SmallCount,
  d: SmallCount,
  l: SmallCount,
  /** on fire when the arena ended */
  fire: z.boolean(),
});
export type FinalStandingsRowV1 = z.infer<typeof FinalStandingsRowV1>;

export const FinalStandingsV1 = z
  .strictObject({
    v: z.literal(1),
    /** ISO instant of the finalize */
    frozenAt: z.iso.datetime({ offset: true }),
    rows: z.array(FinalStandingsRowV1).max(FINAL_STANDINGS_MAX_ROWS),
  })
  .superRefine((doc, ctx) => {
    doc.rows.forEach((row, i) => {
      if (row.rank !== i + 1) ctx.addIssue({ code: "custom", path: ["rows", i, "rank"], message: `rank ${row.rank} at position ${i + 1}` });
      if (row.w + row.d + row.l !== row.games) {
        ctx.addIssue({ code: "custom", path: ["rows", i, "games"], message: "games must equal w + d + l" });
      }
    });
  });
export type FinalStandingsV1 = z.infer<typeof FinalStandingsV1>;

/** Writer side (INT-11b): validates (ranks 1..n in order, w + d + l = games), enforces the size cap. Throws. */
export function buildFinalStandings(doc: unknown): FinalStandingsV1 {
  const parsed = FinalStandingsV1.parse(doc);
  const size = Buffer.byteLength(JSON.stringify(parsed), "utf8");
  if (size > FINAL_STANDINGS_MAX_BYTES) throw new Error(`FinalStandingsV1 is ${size} B (> ${FINAL_STANDINGS_MAX_BYTES})`);
  return parsed;
}

/** Reader side (TOU-11): the document, or null for a missing or malformed value. Never throws. */
export function parseFinalStandings(raw: unknown): FinalStandingsV1 | null {
  const r = FinalStandingsV1.safeParse(raw);
  return r.success ? r.data : null;
}
