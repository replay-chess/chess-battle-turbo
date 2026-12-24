// Member Learn routes (phase-08 plan §7.3 LRN-1/2/3, §8.6 payload, §8.8 drill). Registry entries: registry/learn.ts.
// Handlers: WEB/app/api/learn/** (WP-7 LRN-1/2, WP-8 LRN-3).
//
// Server and test use only (zod). Client code imports the TYPES, and hands a schema to api() only outside production
// builds (IC §3).
import { z } from "zod";
import { Color, IsoDateTime, Slug } from "./common";

// ── LRN-1 `GET /api/learn/progress` ──────────────────────────────────────────────────────────────────────────────

export const LessonProgressQuery = z.union([z.strictObject({ legend: Slug }), z.strictObject({ scope: z.literal("all") })]);
export type LessonProgressQuery = z.infer<typeof LessonProgressQuery>;

export const LESSON_STATUSES = ["not_started", "in_progress", "completed"] as const;
export const LessonStatusWire = z.enum(LESSON_STATUSES);
export type LessonStatusWire = z.infer<typeof LessonStatusWire>;

export const Stars = z.number().int().min(0).max(3);

export const LessonProgressSummary = z.object({
  legends: z.array(
    z.object({
      legendSlug: Slug,
      /** "Morphy". */
      legendShort: z.string().max(20),
      done: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
      nextSlug: Slug.nullable(),
      lessons: z.array(z.object({ slug: Slug, status: LessonStatusWire, bestStars: Stars })),
    }),
  ),
});
export type LessonProgressSummary = z.infer<typeof LessonProgressSummary>;

// ── LRN-2 `POST /api/learn/lessons/{slug}/progress` ──────────────────────────────────────────────────────────────

export const LESSON_EVENT_SEQ_MAX = 2000;
export const LESSON_EVENTS_MAX = 20;
/** LRN-2 body cap (beacon-capable `text/plain` JSON). */
export const LESSON_PROGRESS_MAX_BODY_BYTES = 8_192;

const Seq = z.number().int().min(1).max(LESSON_EVENT_SEQ_MAX);

export const CHECKPOINT_RESULTS = ["first_try", "after_wrong", "hint", "shown"] as const;
export const CheckpointResult = z.enum(CHECKPOINT_RESULTS);
export type CheckpointResult = z.infer<typeof CheckpointResult>;

export const LessonEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start"), seq: Seq, resume: z.boolean(), contentVersion: z.number().int().min(1) }),
  z.strictObject({ type: z.literal("checkpoint"), seq: Seq, ply: z.number().int().min(1).max(600), result: CheckpointResult }),
  z.strictObject({ type: z.literal("position"), seq: Seq, ply: z.number().int().min(0).max(600) }),
  z.strictObject({
    type: z.literal("complete"),
    seq: Seq,
    hints: z.number().int().min(0).max(20),
    shown: z.number().int().min(0).max(20),
    firstTry: z.number().int().min(0).max(20),
    durationMs: z.number().int().min(0).max(14_400_000),
  }),
]);
export type LessonEvent = z.infer<typeof LessonEvent>;

/** Where a lesson was opened from (D8-11). `LESSON_FROM` of @repo/analytics; p08-learn-drift.test.ts keeps them equal. */
export const LESSON_ENTRIES = ["legend", "guide", "train", "plan", "home", "summary", "bank", "weakness"] as const;
export const LessonEntry = z.enum(LESSON_ENTRIES);
export type LessonEntry = z.infer<typeof LessonEntry>;

export const LessonProgressBody = z.strictObject({
  runId: z.uuid(),
  /** Ordered by seq; the server sorts defensively. */
  events: z.array(LessonEvent).min(1).max(LESSON_EVENTS_MAX),
  /**
   * Native N4: the entry the lesson was opened from; it decides `next` ("legend" follows the legend's own order, any
   * other the learning path). Without it the server reads `?from=` of the web player's Referer, which an app never sends.
   */
  from: LessonEntry.optional(),
});
export type LessonProgressBody = z.infer<typeof LessonProgressBody>;

export const LessonProgressOut = z.object({
  status: LessonStatusWire,
  lastPly: z.number().int().nullable(),
  /** Set once this run completed. */
  stars: z.number().int().min(1).max(3).nullable(),
  bestStars: Stars,
  attempts: z.number().int().nonnegative(),
  milestone: z.enum(["first_lesson"]).nullable(),
  next: z.object({ slug: Slug, title: z.string().max(80), legendShort: z.string().max(20) }).nullable(),
  /** P5's plan bitmask after this write (the hub patches without a refetch). */
  planDone: z.number().int().nonnegative(),
});
export type LessonProgressOut = z.infer<typeof LessonProgressOut>;

export const LessonSlugParams = z.object({ slug: Slug });
export type LessonSlugParams = z.infer<typeof LessonSlugParams>;

// ── LRN-3 `POST /api/learn/openings/{slug}/drill` ────────────────────────────────────────────────────────────────

/** A line shorter than this is not drilled (plan §8.8): `409 conflict {reason: "drill_not_available"}`. */
export const DRILL_MIN_PLIES = 4;

export const DrillCompleteBody = z.strictObject({
  clientAttemptId: z.uuid(),
  mistakes: z.number().int().min(0).max(50),
  hintsUsed: z.number().int().min(0).max(20),
  timeMs: z.number().int().min(0).max(3_600_000),
  /** Client clock, clamped to [now − 7 d, now + 5 min] like P5. */
  reviewedAt: IsoDateTime,
});
export type DrillCompleteBody = z.infer<typeof DrillCompleteBody>;

export const DrillCompleteOut = z.object({
  card: z.object({
    ref: z.string().max(40),
    due: IsoDateTime,
    /** "Fri 08:00". */
    dueLabel: z.string().max(40),
    created: z.boolean(),
    rescheduled: z.boolean(),
  }),
});
export type DrillCompleteOut = z.infer<typeof DrillCompleteOut>;

export const OpeningDrillParams = z.object({ slug: Slug });
export type OpeningDrillParams = z.infer<typeof OpeningDrillParams>;

// ── Server-loaded payloads (RSC props; no route of their own) ────────────────────────────────────────────────────

/** `getDrill(slug)` (plan §5.3 S11): the line drill's script. The line is the script; no engine. */
export const OpeningDrill = z.object({
  slug: Slug,
  eco: z.string().regex(/^[A-E]\d{2}$/),
  name: z.string().max(200),
  startFen: z.string().max(100),
  userColor: Color,
  plies: z.object({ san: z.array(z.string().max(10)), uci: z.array(z.string().max(5)), fens: z.array(z.string().max(100)) }),
  ideas: z.array(z.string().max(200).nullable()),
  /** The ECO family description (`lib/catalog/eco.ts`): the drill's intro idea. */
  intro: z.string().max(400),
});
export type OpeningDrill = z.infer<typeof OpeningDrill>;

export const LessonStepPayload = z.object({
  ply: z.number().int().min(0),
  san: z.string().max(10),
  uci: z.string().max(5),
  /** The position after the move. */
  fen: z.string().max(100),
  narration: z.string().max(600).nullable(),
  checkpoint: z
    .object({
      prompt: z.string().max(300),
      hint: z.string().max(300),
      correctText: z.string().max(400),
      /** "best" | "brilliant" | "great_find": an open set. */
      badge: z.string().max(32),
      /** UCI moves accepted beside the legend's own. */
      alsoAccept: z.array(z.string().max(5)),
    })
    .nullable(),
});
export type LessonStepPayload = z.infer<typeof LessonStepPayload>;

/**
 * `getLessonPayload(slug)` (plan §8.6), about 6 KB for the Opera Game, shipped whole to the member's player (D8-14:
 * lesson content, including the legend's moves, is not a spoiler). The web player gets it as an RSC prop, the apps from
 * `GET /api/learn/lessons/{slug}`.
 */
export const LessonPayload = z.object({
  slug: Slug,
  title: z.string().max(80),
  idea: z.string().max(120),
  legend: z.object({ slug: Slug, short: z.string().max(20), name: z.string() }),
  event: z.string().max(80),
  year: z.number().int(),
  whiteName: z.string().max(40),
  blackName: z.string().max(40),
  legendColor: Color,
  /** = legendColor. */
  orient: Color,
  startPly: z.number().int().min(0),
  endPly: z.number().int().min(0),
  startFen: z.string().max(100),
  /** One per ply in (startPly, endPly]. */
  steps: z.array(LessonStepPayload),
  intro: z.string(),
  story: z.string(),
  outro: z.string(),
  durationSec: z.number().int().min(0),
  contentVersion: z.number().int().min(1),
  /** "lesson 2 of 5": `order` counts this lesson among the legend's published lessons. */
  legendIndex: z.object({ order: z.number().int().min(0), total: z.number().int().min(0) }),
  playItOut: z.object({ positionSlug: Slug, fromMove: z.number().int().min(1) }).nullable(),
});
export type LessonPayload = z.infer<typeof LessonPayload>;

// ── Native N3 `GET /api/learn/lessons/{slug}` ───────────────────────────────────────────────────────────────────

/** The member's saved progress in one lesson (the web player's resume point and the complete screen's stars). */
export const LessonProgressState = z.object({
  status: LessonStatusWire,
  /** The last position reached in the current run; null when it completed or never moved. */
  lastPly: z.number().int().nullable(),
  /** The content version that run was played on; it is stale when it differs from the lesson's `contentVersion`. */
  contentVersion: z.number().int().min(1),
  bestStars: Stars,
  lastStars: Stars,
  attempts: z.number().int().nonnegative(),
  /** The current run's answers, by checkpoint ply. */
  checkpoints: z.record(z.string(), CheckpointResult),
});
export type LessonProgressState = z.infer<typeof LessonProgressState>;

/** `progress` is null for a lesson the member never started. */
export const LessonDetail = z.object({ lesson: LessonPayload, progress: LessonProgressState.nullable() });
export type LessonDetail = z.infer<typeof LessonDetail>;
