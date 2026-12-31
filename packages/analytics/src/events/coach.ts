// AI coach events (phase-07 plan §10.1, TST X6): the coach screens, palette Ask and the review-text views (client,
// `trackCoach()` in apps/web/lib/analytics/coach-events.ts), plus the cost and service records the web sends in
// `after()` (WEB/lib/coach/telemetry.server.ts) and the worker's REVIEW_TEXT job, with `distinct_id` = User.referenceId.
//
// Closed property sets. Never a question or answer text, a FEN, SAN, a ref or an opponent name: lengths, counts, keys
// and enums only (the e2e telemetry fixture runs findPii on every captured event). Plies are bucketed to multiples of
// 10 as in the review events. `model` / `fallbackFrom` are OpenRouter model ids (provider/model[:variant]), and a
// refusal `category` is the provider's `native_finish_reason` (or `content_filter`): both are opaque identifiers, not
// user content, so they are strings with a strict character set.
//
// OpenRouter adaptation of the plan's server props (interface check §0): `thinkingMode` → `reasoning` (the boolean
// `coach-reasoning` flag), the plan's `cacheWrite1h` → `reasoningTokens` (OpenRouter reports one cache-write class
// and the reasoning tokens), `fallbackFrom` = the requested model when OpenRouter served another one through `models[]`.
import { z } from "zod";

// ── Shared property types (drift-tested against @repo/contracts/http/coach in coach.test.ts) ────────────────────
export const COACH_EVENT_SCOPES = ["game", "general"] as const;
export const COACH_EVENT_KINDS = ["chip", "typed", "whatif", "explain"] as const;
export const COACH_FALLBACK_REASONS = ["unverified", "timeout", "upstream", "refusal", "engine_unavailable", "paused"] as const;
export const COACH_QUOTA_STATES = ["ok", "low", "reached", "ended"] as const;
export const COACH_FAIR_USE_SCOPES = ["day", "month", "trial", "cost"] as const;
export const COACH_PERIODS = ["month", "trial"] as const;
export const COACH_FEEDBACK_REASONS = ["wrong_move", "wrong_eval", "unclear", "other"] as const;
export const COACH_OPEN_SOURCES = [
  "moment",
  "summary",
  "complete",
  "archive",
  "bank",
  "palette",
  "phone_topbar",
  "shortcut",
  "compare",
  "direct",
] as const;
/** Client-side stream failures (WEB/lib/sse.ts `SseIdleError` = idle) plus the in-stream frame codes. */
export const COACH_STREAM_ERROR_CODES = ["idle", "network", "protocol", "http", "upstream_error", "upstream_timeout", "internal"] as const;
export const COACH_ANSWER_STATUSES = ["complete", "fallback", "failed", "aborted"] as const;
export const COACH_STOP_SOURCES = ["client", "beacon", "deadline"] as const;
/** The tools of §7.6, in their frozen order. */
export const COACH_TOOLS = ["analyse_position", "play_moves", "square_facts", "legal_moves", "game_ply", "opening_lookup", "recent_games"] as const;
/** Where a tool's answer came from: stored analysis, the worker's engine, or chess.js in the request. */
export const COACH_TOOL_SOURCES = ["storage", "worker", "local"] as const;
/** The verifier's rule ids (PKG/chess-analysis/src/verify, §8.4). */
export const COACH_VERIFY_RULES = ["V1", "V2", "V3", "V4", "V5", "V6", "V7", "V8", "V9", "V10", "V11", "V12", "V13", "V14"] as const;
// P10 appended `paused` (phase-10 §11.4; the drift test keeps this equal to SUBSCRIPTION_REASONS).
export const COACH_PAYWALL_REASONS = ["trial_available", "trial_used", "expired", "payment_failed", "paused"] as const;
export const COACH_PAYWALL_TRIGGERS = ["http_402", "entitlement_event", "on_load"] as const;
export const COACH_JUDGEMENTS = [
  "brilliant",
  "great",
  "best",
  "excellent",
  "good",
  "book",
  "forced",
  "interesting",
  "inaccuracy",
  "mistake",
  "miss",
  "blunder",
] as const;

const count = (max = 10_000) => z.number().int().min(0).max(max);
const ms = z.number().int().min(0).max(86_400_000);
const tokens = z.number().int().min(0).max(10_000_000);
const microUsd = z.number().int().min(0).max(1_000_000_000);
/** A ply rounded down to a multiple of 10 (no exact move number leaves the client; as the review events). */
const plyBucket = z.number().int().min(0).max(1_200).multipleOf(10);
const scope = z.enum(COACH_EVENT_SCOPES);
const kind = z.enum(COACH_EVENT_KINDS);
const fallbackReason = z.enum(COACH_FALLBACK_REASONS);
const paywallReason = z.enum(COACH_PAYWALL_REASONS);
/** A suggestion chip key (`why_bad`, `plan:attack`), never its label. */
const chipKey = z.string().regex(/^[a-z0-9]+(?:[_:-][a-z0-9]+)*$/).max(32);
/** An OpenRouter model id (`provider/model-name:variant`) or `mock`; ≤ 100 like `coach_messages.model`. */
const modelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/);
const promptVersion = z.number().int().min(1).max(9_999);
const usd = z.number().min(0).max(1_000_000);

export const coachClientEvents = {
  coach_opened: z
    .object({
      source: z.enum(COACH_OPEN_SOURCES),
      scope,
      hasExplain: z.boolean(),
      /** Bucketed; null on the general thread. */
      ply: plyBucket.nullable(),
      threadMessages: count(),
      quotaState: z.enum(COACH_QUOTA_STATES),
    })
    .strict(),
  coach_suggestion_shown: z.object({ keys: z.array(chipKey).max(4), scope }).strict(),
  coach_question_sent: z
    .object({ kind, chipKey: chipKey.optional(), length: count(500), scope, retry: z.boolean() })
    .strict(),
  coach_first_sentence: z.object({ ms, kind, replay: z.boolean() }).strict(),
  coach_answer_shown: z
    .object({ verified: z.boolean(), sentences: count(40), truncated: z.boolean(), fallbackReason: fallbackReason.optional(), ms })
    .strict(),
  coach_stopped: z.object({ afterMs: ms, sentencesShown: count(40) }).strict(),
  coach_stream_error: z.object({ code: z.enum(COACH_STREAM_ERROR_CODES), sentencesShown: count(40) }).strict(),
  coach_fallback_shown: z.object({ reason: fallbackReason }).strict(),
  coach_retry_clicked: z.object({ fromStatus: z.enum(["failed", "fallback", "aborted"]) }).strict(),
  coach_show_on_board: z.object({ messageAgeSec: count(31_536_000) }).strict(),
  coach_listen: z.object({ messageAgeSec: count(31_536_000) }).strict(),
  coach_copy: z.object({ messageAgeSec: count(31_536_000) }).strict(),
  /** `scope` = `burst` for a 429 `rate_limited`, else the fair-use cap of a 429 `fair_use_limit`. */
  coach_rate_limited: z
    .object({
      code: z.enum(["rate_limited", "fair_use_limit"]),
      scope: z.enum(["burst", ...COACH_FAIR_USE_SCOPES]),
      retryAfterSec: count(3_000_000),
    })
    .strict(),
  coach_in_flight: z.object({}).strict(),
  coach_paywall_shown: z.object({ reason: paywallReason, trigger: z.enum(COACH_PAYWALL_TRIGGERS) }).strict(),
  coach_paywall_renew_clicked: z.object({ reason: paywallReason }).strict(),
  coach_engine_line_clicked: z.object({ reason: paywallReason }).strict(),
  coach_paywall_dismissed: z.object({ reason: paywallReason }).strict(),
  coach_feedback: z.object({ rating: z.enum(["up", "down"]), reason: z.enum(COACH_FEEDBACK_REASONS).optional() }).strict(),
  coach_explain_clicked: z.object({ ply: plyBucket, judgement: z.enum(COACH_JUDGEMENTS), cached: z.boolean() }).strict(),
  /** ⌘K Ask: the question's length only. */
  palette_ask: z.object({ q_len: count(500), suggested: z.boolean(), from_review: z.boolean() }).strict(),
  review_text_viewed: z
    .object({ source: z.enum(["template", "llm"]), verified: z.boolean(), surface: z.enum(["review", "game_over"]) })
    .strict(),
} as const;

/** `member_state` of the cost events (the PERSON_MEMBER_STATES of ./billing.ts). */
export const COACH_MEMBER_STATES = ["free", "trial", "member"] as const;
const memberState = z.enum(COACH_MEMBER_STATES);

export const coachServerEvents = {
  /** One per CO-3 / CO-4 response (replays and stored answers included), from `after()`. */
  coach_answer_completed: z
    .object({
      kind,
      scope,
      status: z.enum(COACH_ANSWER_STATUSES),
      stopSource: z.enum(COACH_STOP_SOURCES).optional(),
      verified: z.boolean(),
      truncated: z.boolean(),
      counted: z.boolean(),
      replay: z.boolean(),
      stored: z.boolean(),
      sentences: count(40),
      toolRounds: count(3),
      regenerated: z.boolean(),
      failedRules: z.array(z.enum(COACH_VERIFY_RULES)).max(COACH_VERIFY_RULES.length),
      /** The served model (`response.model`), or `mock`; absent when no model was called (stored, paused). */
      model: modelId.optional(),
      inputTokens: tokens,
      outputTokens: tokens,
      cacheRead: tokens,
      cacheWrite: tokens,
      reasoningTokens: tokens,
      costMicroUsd: microUsd,
      latencyMs: ms,
      firstSentenceMs: ms.nullable(),
      reasoning: z.boolean(),
      promptVersion,
      period: z.enum(COACH_PERIODS),
      /** The requested model when OpenRouter served another one from `models[]`. */
      fallbackFrom: modelId.optional(),
      /** fix-r28: the member's state when the answer was served (splits coach cost). */
      member_state: memberState.optional(),
    })
    .strict(),
  coach_verification_failed: z
    .object({ rules: z.array(z.enum(COACH_VERIFY_RULES)).min(1).max(COACH_VERIFY_RULES.length), attempt: z.number().int().min(1).max(2), kind })
    .strict(),
  coach_tool_called: z
    .object({ tool: z.enum(COACH_TOOLS), ms, cached: z.boolean(), ok: z.boolean(), source: z.enum(COACH_TOOL_SOURCES) })
    .strict(),
  coach_refusal: z
    .object({ category: z.string().regex(/^[a-z0-9_.:-]{1,64}$/), fallbackServed: z.boolean() })
    .strict(),
  coach_breaker_tripped: z.object({ spendUsd: usd, budgetUsd: usd }).strict(),
  coach_quota_reached: z.object({ scope: z.enum(COACH_FAIR_USE_SCOPES), period: z.enum(COACH_PERIODS) }).strict(),
  /** The worker's REVIEW_TEXT job, one per member side written. */
  review_text_generated: z
    .object({
      status: z.enum(["ready", "fallback"]),
      model: modelId.optional(),
      ms,
      costMicroUsd: microUsd,
      failedFields: count(32),
      regenerated: z.boolean(),
      promptVersion,
      /** fix-r28: the member's state when the text was written (splits review-text cost). */
      member_state: memberState.optional(),
    })
    .strict(),
  coach_hint_served: z
    .object({ level: z.union([z.literal(1), z.literal(2)]), source: z.enum(["template", "llm"]), cached: z.boolean() })
    .strict(),
} as const;

export const coachEvents = { ...coachClientEvents, ...coachServerEvents } as const;
