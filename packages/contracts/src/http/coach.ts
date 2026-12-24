// AI coach contracts (phase-07 plan §7.1–§7.3; D1, D2, D5, D6, D11, D19, D20). Handlers: WEB/app/api/coach/** (P7-D1,
// P7-D2); endpoint entries: ./registry/coach.ts. Client code imports TYPES only from this module (AP-12): the coach
// route chunks must not contain zod at runtime, so the SSE frame union is validated by the client parser in
// development only, through a dynamic import.
//
// Conventions (interface check §1): instants are `IsoDateTime` (UTC with `Z`, API §2.2), refs are cuids, SAN is never
// parsed out of free text on the client, and every number shown comes from these payloads. The sentence shape is the
// review's `Sentence {t, v}` (./review.ts), so a stored review sentence and a coach sentence are the same object.
import { z } from "zod";
import { COACH_QUESTION_MAX_CHARS } from "../limits";
import { FAIR_USE_SCOPES } from "./codes";
import { CursorParam, IsoDateTime, Limit, Ref, Uci } from "./common";
import { Sentence } from "./review";

// ── Primitives ──────────────────────────────────────────────────────────────────────────────────────────────────
/** A board square, `a1`…`h8`. */
export const Square = z.string().regex(/^[a-h][1-8]$/);
export type Square = z.infer<typeof Square>;

/** A FEN as the server produced it (chess.js output; legality is the server's job, never the client's). */
const ServerFen = z.string().min(1).max(100);

/** A chip / suggestion key: lowercase words joined by `_`, `-` or `:` (`why_bad`, `what_if`, `plan:attack`). */
export const CoachChipKey = z.string().regex(/^[a-z0-9]+(?:[_:-][a-z0-9]+)*$/).max(32);
export type CoachChipKey = z.infer<typeof CoachChipKey>;

export const COACH_SCOPES = ["game", "general"] as const;
export const CoachScope = z.enum(COACH_SCOPES);
export type CoachScope = z.infer<typeof CoachScope>;

/** How a question was asked: a suggestion chip, typed text, a move played on the board, or the Explain card. */
export const COACH_KINDS = ["chip", "typed", "whatif", "explain"] as const;
export const CoachKind = z.enum(COACH_KINDS);
export type CoachKind = z.infer<typeof CoachKind>;

/**
 * Why an answer is the engine line instead of the coach's text (§4.2.8 second lines). `paused` = the global daily
 * breaker or an exhausted OpenRouter credit balance (no model call); `upstream` = OpenRouter or the model provider
 * failed after the retries; `refusal` = `finish_reason: "content_filter"` or a `refusal` field (interface check §0).
 */
export const FALLBACK_REASONS = ["unverified", "timeout", "upstream", "refusal", "engine_unavailable", "paused"] as const;
export const FallbackReason = z.enum(FALLBACK_REASONS);
export type FallbackReason = z.infer<typeof FallbackReason>;

/** The engine's best line from a position: the fallback answer, the paywall's "engine line" and the hint source. */
export const EngineLine = z.object({
  fen: ServerFen,
  moveNo: z.number().int().min(1),
  sideToMove: z.enum(["w", "b"]),
  san: z.array(z.string().min(1).max(10)).min(1).max(8),
  uci: z.array(Uci).min(1).max(8),
  /** "+2.7", "−0.6", "M3", "−M2" (White's view; U+2212 or ASCII minus). */
  evalText: z.string().max(8),
});
export type EngineLine = z.infer<typeof EngineLine>;

// ── Fair use (§8.9, D6) ─────────────────────────────────────────────────────────────────────────────────────────
export const COACH_QUOTA_STATES = ["ok", "low", "reached", "ended"] as const;
export const COACH_QUOTA_PERIODS = ["month", "trial"] as const;

/**
 * The viewer's fair-use position. `scope` = the cap that is reached (state `reached`), or the nearest one (`low`), else
 * null. Trialists are metered per trial, members per calendar month in their time zone. `resetsAt` = the next local
 * midnight (day), the 1st of next month 00:00 local (month, member cost) or `trialEndsAt` (trial, trial cost), as a
 * UTC instant; `label` is the pre-rendered footer label (§4.2.8, from WEB/lib/coach/copy.ts).
 */
export const CoachQuota = z.object({
  state: z.enum(COACH_QUOTA_STATES),
  scope: z.enum(FAIR_USE_SCOPES).nullable(),
  period: z.enum(COACH_QUOTA_PERIODS),
  remainingToday: z.number().int().min(0),
  remainingPeriod: z.number().int().min(0),
  resetsAt: IsoDateTime,
  label: z.string().max(60),
});
export type CoachQuota = z.infer<typeof CoachQuota>;

/** `details` of a 429 `fair_use_limit` (the envelope also carries `retryAfterSec`, seconds until `resetsAt`). */
export const CoachFairUseDetails = z.object({
  resetsAt: IsoDateTime,
  scope: z.enum(FAIR_USE_SCOPES),
});
export type CoachFairUseDetails = z.infer<typeof CoachFairUseDetails>;

// ── Messages ────────────────────────────────────────────────────────────────────────────────────────────────────
export const ARROW_TONES = ["pv-1", "pv-2", "neutral", "bad"] as const;

/** What an answer draws on the board ("Show on board"): ≤ 4 arrows, ≤ 6 squares, and the line it talks about. */
export const Annotation = z.object({
  arrows: z.array(z.object({ from: Square, to: Square, tone: z.enum(ARROW_TONES) })).max(4),
  squares: z.array(Square).max(6),
  line: z.object({ fen: ServerFen, san: z.array(z.string().min(1).max(10)).max(8), uci: z.array(Uci).max(8) }).nullable(),
});
export type Annotation = z.infer<typeof Annotation>;

export const COACH_MESSAGE_STATUSES = ["streaming", "complete", "fallback", "failed", "aborted"] as const;
export const CoachMessageStatus = z.enum(COACH_MESSAGE_STATUSES);
export type CoachMessageStatus = z.infer<typeof CoachMessageStatus>;

export const CoachRating = z.enum(["up", "down"]);
export type CoachRating = z.infer<typeof CoachRating>;

/** The longest stored text of one message (a user question is ≤ 500; an answer is 2–4 verified sentences). */
export const COACH_MESSAGE_TEXT_MAX = 4_000;
/** Sentences of one answer (the model writes 2–4; a regenerate plus the engine-line sentence stays far below). */
export const COACH_MESSAGE_SENTENCES_MAX = 24;
/** The fallback's text: the first line plus the reason line of §4.2.8. */
export const COACH_FALLBACK_TEXT_MAX = 300;

export const CoachFallbackView = z.object({
  reason: FallbackReason,
  text: z.string().max(COACH_FALLBACK_TEXT_MAX),
  engineLine: EngineLine.nullable(),
});
export type CoachFallbackView = z.infer<typeof CoachFallbackView>;

export const COACH_CHECK_SOURCES = ["game", "engine", "tool", "whatif"] as const;
/** A move the verifier resolved in a sentence and where the facts vouch for it (frame `checks[]`, stored `c`). */
export const CoachCheck = z.object({ san: z.string().min(1).max(10), source: z.enum(COACH_CHECK_SOURCES) });
export type CoachCheck = z.infer<typeof CoachCheck>;
/**
 * A coach answer's sentence: P3's Sentence plus `c`, the moves the server's verifier checked in it (FIX-3 S2). The
 * client marks a move chip "checked" only when its SAN is in `c`; rows written before FIX-3 carry none.
 */
export const CoachSentence = Sentence.extend({ c: z.array(CoachCheck).max(12).optional() });
export type CoachSentence = z.infer<typeof CoachSentence>;

/** One message of a thread. A user message has `role: "user"`, its question in `text` and no sentences. */
export const CoachMessageView = z.object({
  ref: Ref,
  role: z.enum(["user", "coach"]),
  kind: CoachKind,
  status: CoachMessageStatus,
  ply: z.number().int().min(0).nullable(),
  text: z.string().max(COACH_MESSAGE_TEXT_MAX).nullable(),
  sentences: z.array(CoachSentence).max(COACH_MESSAGE_SENTENCES_MAX),
  verified: z.boolean(),
  fallback: CoachFallbackView.nullable(),
  annotations: Annotation.nullable(),
  rating: CoachRating.nullable(),
  createdAt: IsoDateTime,
  /**
   * Round 11 (judge 13): CO-4 can answer this message again (a fallback, failed or stopped answer of the current prompt
   * version, with its question). Absent (an older server) reads as true; the page shows Try again only when true.
   */
  retryable: z.boolean().optional(),
});
export type CoachMessageView = z.infer<typeof CoachMessageView>;

// ── Per-ply view (D20): an RSC prop built by buildPlyView(), never part of a query key ──────────────────────────
export const CoachSuggestion = z.object({ key: CoachChipKey, label: z.string().min(1).max(80) });
export type CoachSuggestion = z.infer<typeof CoachSuggestion>;

export const PlyView = z.object({
  ply: z.number().int().min(0),
  position: z.object({
    fen: ServerFen,
    sideToMove: z.enum(["w", "b"]),
    orient: z.enum(["w", "b"]),
    lastMove: z.object({ from: Square, to: Square, san: z.string().min(1).max(10) }).nullable(),
    /** "After 18…Bg3 · White to move". */
    label: z.string().max(80),
  }),
  explain: z
    .object({
      ply: z.number().int().min(0),
      san: z.string().min(1).max(10),
      /** The review's judgement key (`miss`, `blunder`, …). */
      judgement: z.string().max(16),
      /** "Miss". */
      label: z.string().max(24),
      /** The question the Explain button asks. */
      question: z.string().max(120),
      /** A stored verified explanation exists (CO-3 streams it with `meta.model: "stored"`). */
      cached: z.boolean(),
    })
    .nullable(),
  starter: z.object({ sentences: z.array(z.string().max(300)).max(3) }).nullable(),
  suggestions: z.array(CoachSuggestion).max(4),
  engineLine: EngineLine.nullable(),
});
export type PlyView = z.infer<typeof PlyView>;

// ── CO-1 GET /api/coach/context ─────────────────────────────────────────────────────────────────────────────────
export const CoachContextQuery = z
  .strictObject({
    scope: CoachScope.default("game"),
    gameRef: Ref.optional(),
    /** Only to include `plyView` (tests, /dev); never in the client query key (D20). */
    ply: z.coerce.number().int().min(0).max(1000).optional(),
    /**
     * Native 08 B3: `1` includes `plyView` without naming a ply, at the page's own default (the first key moment, else
     * the best decision, else the last ply), as `/coach` opens it. With `ply` that ply wins.
     */
    view: z.enum(["0", "1"]).optional(),
    explain: z.enum(["0", "1"]).optional(),
  })
  .refine((q) => q.scope === "general" || !!q.gameRef, { path: ["gameRef"], message: "required when scope=game" });
export type CoachContextQuery = z.infer<typeof CoachContextQuery>;

export const COACH_ANALYSIS_STATUSES = ["done", "running", "failed", "none"] as const;
/** Messages CO-1 returns as page 0 (oldest → newest); CO-2 pages back from `nextCursor`. */
export const COACH_CONTEXT_MESSAGES_MAX = 20;

/** The ply-free context (D20): `qk.coach.context({scope, gameRef?})`. */
export const CoachContext = z.object({
  scope: CoachScope,
  thread: z.object({ ref: Ref, title: z.string().max(120) }).nullable(),
  messages: z.array(CoachMessageView).max(COACH_CONTEXT_MESSAGES_MAX),
  nextCursor: z.string().max(256).nullable(),
  /** Game threads only. `opponentName` is rendered from the database and never sent to the model (D15). */
  game: z
    .object({
      ref: Ref,
      opponentName: z.string().max(100),
      /** FIX-C (m6): the member's name as the review shows it (an imported game's own handle); absent → the account name. */
      userName: z.string().max(120).optional(),
      /** The player bars' ratings ("tal_fan_77 1203 · Black"); null when the game has none. */
      userRating: z.number().int().min(0).max(4000).nullable().optional(),
      opponentRating: z.number().int().min(0).max(4000).nullable().optional(),
      /** The bars' labels by the review's rule ("1203?" provisional, "≈800" a bot); absent → the plain number. */
      userRatingLabel: z.string().max(12).optional(),
      opponentRatingLabel: z.string().max(12).optional(),
      userColor: z.enum(["w", "b"]),
      result: z.string().max(16),
      openingName: z.string().max(120).nullable(),
    })
    .nullable(),
  /**
   * General thread only: the player bars of the board's game (the newest analysed one). UI only, never sent to the
   * model (D15); null when the member has none.
   */
  latestGame: z
    .object({
      opponentName: z.string().max(100),
      userName: z.string().max(120).optional(),
      userRating: z.number().int().min(0).max(4000).nullable(),
      opponentRating: z.number().int().min(0).max(4000).nullable(),
      userRatingLabel: z.string().max(12).optional(),
      opponentRatingLabel: z.string().max(12).optional(),
      userColor: z.enum(["w", "b"]),
    })
    .nullable()
    .optional(),
  analysis: z.object({
    status: z.enum(COACH_ANALYSIS_STATUSES),
    gradedPlies: z.number().int().min(0),
    totalPlies: z.number().int().min(0),
  }),
  quota: CoachQuota,
  limits: z.object({ questionMaxChars: z.literal(COACH_QUESTION_MAX_CHARS) }),
  /** Present iff the request named `ply`. */
  plyView: PlyView.optional(),
});
export type CoachContext = z.infer<typeof CoachContext>;

// ── CO-2 GET /api/coach/threads/{ref}/messages ──────────────────────────────────────────────────────────────────
export const COACH_THREAD_PAGE_MAX = 30;

export const CoachRefParams = z.object({ ref: Ref });
/**
 * CO-9's target: the answer's ref, or (round 8: a Stop before `meta`, when the page has no ref yet) the question's
 * clientId, so the stream that never told the page its ref can still be stopped.
 */
export const CoachStopParams = z.object({ ref: z.union([Ref, z.string().uuid()]) });
export type CoachRefParams = z.infer<typeof CoachRefParams>;

export const CoachThreadMessagesQuery = z.strictObject({
  /** The keyset cursor of the oldest message the client holds (`nextCursor` of the previous page). */
  before: CursorParam,
  limit: Limit(20, COACH_THREAD_PAGE_MAX),
});
export type CoachThreadMessagesQuery = z.infer<typeof CoachThreadMessagesQuery>;

/** The older page: items oldest → newest; `nextCursor` null when there is nothing older. */
export const CoachThreadPage = z.object({
  items: z.array(CoachMessageView).max(COACH_THREAD_PAGE_MAX),
  nextCursor: z.string().max(256).nullable(),
});
export type CoachThreadPage = z.infer<typeof CoachThreadPage>;

// ── CO-3 POST /api/coach/messages ───────────────────────────────────────────────────────────────────────────────
/** CO-3's body limit (§7.2). */
export const COACH_ASK_MAX_BODY_BYTES = 32_768;

export const CoachAsk = z
  .strictObject({
    /** Idempotency: the USER row's `(userId, clientId)` partial unique, inserted before any model call (AP-46). */
    clientId: z.uuid(),
    scope: CoachScope.default("game"),
    threadRef: Ref.optional(),
    gameRef: Ref.optional(),
    ply: z.number().int().min(0).max(1000).optional(),
    kind: CoachKind,
    chipKey: CoachChipKey.optional(),
    question: z.string().trim().min(1).max(COACH_QUESTION_MAX_CHARS),
    whatIfUci: Uci.optional(),
  })
  .refine((b) => b.kind !== "whatif" || !!b.whatIfUci, { path: ["whatIfUci"], message: "required for whatif" })
  .refine((b) => b.scope === "general" || (!!b.gameRef && b.ply !== undefined), { path: ["gameRef"], message: "gameRef and ply required" });
export type CoachAsk = z.infer<typeof CoachAsk>;
/** What the client sends (before defaults). */
export type CoachAskInput = z.input<typeof CoachAsk>;

// ── SSE frames (§7.3): one discriminated union, validated by the client parser in development only (AP-12) ──────
/** The server writes a `: ping` comment this often; the client's idle watchdog fires later (WEB/lib/sse.ts). */
export const COACH_SSE_PING_MS = 15_000;
export const COACH_SSE_IDLE_MS = 25_000;
/** The verified sentence text limit (same as the review's Sentence). */
export const COACH_SENTENCE_MAX = 400;

export const COACH_STREAM_PHASES = ["thinking", "engine", "writing", "rechecking"] as const;
/** In-stream `error.code`: frame codes, not HTTP codes (never added to codes.ts). */
export const COACH_STREAM_ERROR_CODES = ["upstream_error", "upstream_timeout", "internal"] as const;

export const CoachMetaFrame = z.object({
  threadRef: Ref,
  userMessageRef: Ref,
  coachMessageRef: Ref,
  /** `llm` = a model call; `stored` = a stored verified explanation; `template` = no model (paused, engine line). */
  model: z.enum(["llm", "stored", "template"]),
  /** An idempotent repeat or a reused chip answer (§7.5). */
  replay: z.boolean(),
});
export const CoachStatusFrame = z.object({
  phase: z.enum(COACH_STREAM_PHASES),
  label: z.string().max(80).optional(),
});
export const CoachSentenceFrame = z.object({
  i: z.number().int().min(0),
  text: z.string().min(1).max(COACH_SENTENCE_MAX),
  /** Only verified sentences are ever sent (R-VER-01). */
  verified: z.literal(true),
  checks: z.array(CoachCheck).max(12),
});
export const CoachAnnotationFrame = Annotation.extend({ i: z.number().int().min(0) });
export const CoachRetractFrame = z.object({ fromIndex: z.number().int().min(0), reason: z.literal("unverified") });
export const CoachDoneFrame = z.object({
  verified: z.boolean(),
  /** The question counter went up (D5): only a model-written answer that `done` closes. */
  counted: z.boolean(),
  truncated: z.boolean(),
  stopped: z.boolean(),
});
export const CoachErrorFrame = z.object({ code: z.enum(COACH_STREAM_ERROR_CODES), retryable: z.boolean() });

export const CoachStreamEvent = z.discriminatedUnion("event", [
  z.object({ event: z.literal("meta"), data: CoachMetaFrame }),
  z.object({ event: z.literal("status"), data: CoachStatusFrame }),
  z.object({ event: z.literal("sentence"), data: CoachSentenceFrame }),
  z.object({ event: z.literal("annotation"), data: CoachAnnotationFrame }),
  z.object({ event: z.literal("retract"), data: CoachRetractFrame }),
  z.object({ event: z.literal("fallback"), data: CoachFallbackView }),
  z.object({ event: z.literal("quota"), data: CoachQuota }),
  z.object({ event: z.literal("done"), data: CoachDoneFrame }),
  z.object({ event: z.literal("error"), data: CoachErrorFrame }),
]);
export type CoachStreamEvent = z.infer<typeof CoachStreamEvent>;
export type CoachStreamEventName = CoachStreamEvent["event"];
export type CoachStreamFrame<N extends CoachStreamEventName> = Extract<CoachStreamEvent, { event: N }>["data"];
export const COACH_STREAM_EVENT_NAMES = [
  "meta",
  "status",
  "sentence",
  "annotation",
  "retract",
  "fallback",
  "quota",
  "done",
  "error",
] as const satisfies readonly CoachStreamEventName[];

/**
 * The order guarantees of §7.3 over a whole response, as a list of violations (empty when the stream is valid). Used by
 * the server's SSE writer tests, the route tests and the e2e stream checks; it does not re-validate frame shapes (parse
 * each frame with CoachStreamEvent first).
 *
 *   meta first · a status before the first sentence · sentence.i from 0, +1 each, restarting at a retract's fromIndex ·
 *   annotation.i names a sentence already sent (and not retracted) · quota immediately before done · exactly one
 *   terminal frame (done or error), and nothing after it.
 */
export function coachStreamProblems(frames: readonly CoachStreamEvent[]): string[] {
  const problems: string[] = [];
  if (frames.length === 0) return ["empty stream"];
  if (frames[0]!.event !== "meta") problems.push(`first frame is ${frames[0]!.event}, not meta`);
  let nextI = 0;
  let sawStatus = false;
  let terminalAt = -1;
  frames.forEach((frame, at) => {
    if (terminalAt >= 0) {
      problems.push(`frame ${at} (${frame.event}) after the terminal frame`);
      return;
    }
    switch (frame.event) {
      case "meta":
        if (at !== 0) problems.push(`frame ${at}: a second meta`);
        break;
      case "status":
        sawStatus = true;
        break;
      case "sentence":
        if (!sawStatus) problems.push(`frame ${at}: sentence before any status`);
        if (frame.data.i !== nextI) problems.push(`frame ${at}: sentence i=${frame.data.i}, expected ${nextI}`);
        nextI = frame.data.i + 1;
        break;
      case "annotation":
        if (frame.data.i >= nextI) problems.push(`frame ${at}: annotation for sentence ${frame.data.i} not sent yet`);
        break;
      case "retract":
        if (frame.data.fromIndex > nextI) problems.push(`frame ${at}: retract from ${frame.data.fromIndex} beyond ${nextI} sentences`);
        nextI = Math.min(nextI, frame.data.fromIndex);
        break;
      case "quota": {
        const next = frames[at + 1];
        if (!next || next.event !== "done") problems.push(`frame ${at}: quota not immediately before done`);
        break;
      }
      case "done":
      case "error":
        terminalAt = at;
        break;
      case "fallback":
        break;
    }
  });
  if (terminalAt < 0) problems.push("no terminal frame (done or error)");
  return problems;
}

// ── CO-4 POST /api/coach/messages/{ref}/retry ───────────────────────────────────────────────────────────────────
/** `{}`; an empty body is accepted too (the client may POST without one). Unknown keys are a 400. */
export const CoachRetryBody = z.strictObject({}).default({});
export type CoachRetryBody = z.infer<typeof CoachRetryBody>;

// ── CO-6 POST /api/coach/hint ───────────────────────────────────────────────────────────────────────────────────
export const CoachHint = z.strictObject({
  fen: z.string().min(1).max(100),
  level: z.union([z.literal(1), z.literal(2)]),
  bestUci: Uci,
  pv: z.array(Uci).max(6),
});
export type CoachHint = z.infer<typeof CoachHint>;

export const CoachHintResponse = z.object({
  text: z.string().min(1).max(200),
  verified: z.boolean(),
  highlight: z.array(Square).max(2),
});
export type CoachHintResponse = z.infer<typeof CoachHintResponse>;

// ── CO-7 POST /api/coach/messages/{ref}/feedback ────────────────────────────────────────────────────────────────
export const COACH_FEEDBACK_REASONS = ["wrong_move", "wrong_eval", "unclear", "other"] as const;

export const CoachFeedback = z.strictObject({
  rating: CoachRating,
  reason: z.enum(COACH_FEEDBACK_REASONS).optional(),
  note: z.string().trim().max(300).optional(),
});
export type CoachFeedback = z.infer<typeof CoachFeedback>;

// ── CO-8 GET /api/coach/suggestions ─────────────────────────────────────────────────────────────────────────────
export const CoachSuggestionsQuery = z.strictObject({ scope: z.literal("general").default("general") });
export type CoachSuggestionsQuery = z.infer<typeof CoachSuggestionsQuery>;

export const CoachSuggestions = z.object({ suggestions: z.array(CoachSuggestion).max(4) });
export type CoachSuggestions = z.infer<typeof CoachSuggestions>;

// CO-5 (GET /api/coach/messages/{ref}) answers CoachMessageView; CO-9 (POST …/stop) takes an empty beacon body and
// answers 204.
