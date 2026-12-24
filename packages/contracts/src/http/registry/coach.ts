import { defineEndpoint } from "../endpoint";
import {
  COACH_ASK_MAX_BODY_BYTES,
  CoachAsk,
  CoachContext,
  CoachContextQuery,
  CoachFeedback,
  CoachHint,
  CoachHintResponse,
  CoachMessageView,
  CoachRefParams,
  CoachStopParams,
  CoachRetryBody,
  CoachStreamEvent,
  CoachSuggestions,
  CoachSuggestionsQuery,
  CoachThreadMessagesQuery,
  CoachThreadPage,
} from "../coach";
import { COACH_LIMITS } from "../../limits";

/**
 * Burst buckets (phase-07 plan §7.2; every window ≤ 60 s, so P1's UNLOGGED table is safe through a Neon suspend,
 * AP-11). `coach-burst` is the one bucket CO-3 and CO-4 share; WEB/lib/coach/limits.server.ts may lower or raise its
 * limit with `COACH_LIMIT_BURST` (the route spec keeps the default the contract tests pin). The day, month, trial and
 * cost caps are durable, counted from `coach_usage_days` by the handler (429 `fair_use_limit`).
 */
export const COACH_BURST_LIMIT = {
  bucket: "coach-burst",
  limit: COACH_LIMITS.burst.limit,
  windowSec: COACH_LIMITS.burst.windowSec,
  by: "user",
} as const;
export const COACH_HINT_LIMIT = { bucket: "coach-hint", limit: 30, windowSec: 60, by: "user" } as const;
export const COACH_FEEDBACK_LIMIT = { bucket: "coach-feedback", limit: 10, windowSec: 60, by: "user" } as const;
export const COACH_STOP_LIMIT = { bucket: "coach-stop", limit: 20, windowSec: 60, by: "user" } as const;

/**
 * Phase-07 plan §7.2 CO-1…CO-9. Handlers: WEB/app/api/coach/** (P7-D1 reads, hint, feedback, stop; P7-D2 the two
 * streams). Every route answers 404 while the `coach` flag is off for the viewer, never sets `max-age > 0` (AP-04) and
 * checks ownership in SQL (`WHERE "userId" = $viewer`): another member's thread, message or game is a 404, not a 403.
 *
 * Auth (§11.1): every route is `member` (non-member 402 `trial_available`, lapsed 402 with the reason), except CO-9
 * Stop, which is `owner`: stopping your own stream is always allowed, also after the membership lapsed, and a message
 * that is not yours is a 404 (the route supplies the `owner()` probe). CO-3 / CO-4 are SSE (`sse` tier): pre-stream
 * failures are JSON envelopes; `response` documents one frame of the stream (`CoachStreamEvent`), not an envelope.
 */
export const coachEndpoints = {
  /** CO-1. The ply-free context (D20): thread page 0, quota, game and analysis status; `ply` adds `plyView`. */
  context: defineEndpoint({
    id: "coach.context",
    method: "GET",
    path: "/api/coach/context",
    auth: "member",
    class: "R2",
    cache: "no-store",
    query: CoachContextQuery,
    response: CoachContext,
    errors: ["not_found"],
    summary: "The coach context of a game (or the general thread) and the viewer's fair-use quota",
  }),
  /** CO-2. The older page of a thread (items oldest → newest). */
  threadMessages: defineEndpoint({
    id: "coach.threads.messages",
    method: "GET",
    path: "/api/coach/threads/{ref}/messages",
    auth: "member",
    class: "R1",
    cache: "no-store",
    params: CoachRefParams,
    query: CoachThreadMessagesQuery,
    response: CoachThreadPage,
    summary: "An older page of one of the viewer's coach threads",
  }),
  /**
   * CO-3. Asks the coach: a `text/event-stream` of CoachStreamEvent frames (§7.3). Idempotent by `clientId` (the USER
   * row is inserted before any model call); one answer in flight per member (409 `in_flight`); analysis not done → 409
   * `conflict {reason: "analysis_not_done"}`; an illegal `whatIfUci` → 422 `illegal_moves`; a fair-use cap → 429
   * `fair_use_limit`; the burst bucket → 429 `rate_limited`. A tripped breaker is a stream with `fallback{paused}`.
   * The native apps: 403 `forbidden {reason: "ai_permission_required", version}` until `prefs.ai` is `allowed`
   * (docs/native R16; CO-4 too; every client with COACH_AI_PERMISSION=everyone).
   */
  ask: defineEndpoint({
    id: "coach.messages.create",
    method: "POST",
    path: "/api/coach/messages",
    auth: "member",
    class: "S",
    cache: "sse",
    rateLimit: COACH_BURST_LIMIT,
    body: CoachAsk,
    response: CoachStreamEvent,
    errors: ["not_found", "forbidden", "conflict", "in_flight", "illegal_moves", "fair_use_limit", "unavailable"],
    maxBodyBytes: COACH_ASK_MAX_BODY_BYTES,
    summary: "Asks the coach a question and streams the verified answer (SSE)",
  }),
  /**
   * CO-4. Regenerates a FAILED, FALLBACK or ABORTED answer in place (same coachMessageRef); counted only on `done`. A
   * complete answer → 409 `conflict {reason: "already_completed"}`; a stream still running → 409 `in_flight`; an answer of
   * an older prompt version (the thread view says `retryable: false`) → 409 `conflict {reason: "not_retryable"}`.
   */
  retry: defineEndpoint({
    id: "coach.messages.retry",
    method: "POST",
    path: "/api/coach/messages/{ref}/retry",
    auth: "member",
    class: "S",
    cache: "sse",
    rateLimit: COACH_BURST_LIMIT,
    params: CoachRefParams,
    body: CoachRetryBody,
    response: CoachStreamEvent,
    errors: ["forbidden", "conflict", "in_flight", "fair_use_limit", "unavailable"],
    maxBodyBytes: 1_024,
    summary: "Regenerates a failed, fallback or stopped coach answer (SSE)",
  }),
  /** CO-5. One message (recovery after a dropped stream). */
  message: defineEndpoint({
    id: "coach.messages.get",
    method: "GET",
    path: "/api/coach/messages/{ref}",
    auth: "member",
    class: "R1",
    cache: "no-store",
    params: CoachRefParams,
    response: CoachMessageView,
    summary: "One of the viewer's coach messages",
  }),
  /**
   * CO-6. The practice / trainer hint wording (template; LLM wording for level 2 behind `coach-hint-llm`). Reuse
   * comes from the Next data cache, never from a `max-age` header (AP-37). An illegal FEN → 422 `illegal_position`;
   * a `bestUci` that is not legal there → 422 `illegal_moves`.
   */
  hint: defineEndpoint({
    id: "coach.hint",
    method: "POST",
    path: "/api/coach/hint",
    auth: "member",
    class: "X",
    cache: "no-store",
    rateLimit: COACH_HINT_LIMIT,
    body: CoachHint,
    response: CoachHintResponse,
    errors: ["illegal_position", "illegal_moves"],
    maxBodyBytes: 1_024,
    summary: "The wording of a hint for a position",
  }),
  /** CO-7. Thumbs up / down on an answer (upsert, last write wins). */
  feedback: defineEndpoint({
    id: "coach.messages.feedback",
    method: "POST",
    path: "/api/coach/messages/{ref}/feedback",
    auth: "member",
    class: "W1",
    cache: "no-store",
    rateLimit: COACH_FEEDBACK_LIMIT,
    params: CoachRefParams,
    body: CoachFeedback,
    status: 204,
    maxBodyBytes: 1_024,
    summary: "Rates a coach answer",
  }),
  /** CO-8. The palette's Ask chips: `private, no-cache` + a strong ETag (304 on a match), never `max-age` (AP-04). */
  suggestions: defineEndpoint({
    id: "coach.suggestions",
    method: "GET",
    path: "/api/coach/suggestions",
    auth: "member",
    class: "R1",
    cache: "private-etag",
    query: CoachSuggestionsQuery,
    response: CoachSuggestions,
    summary: "Suggested questions for the general coach thread",
  }),
  /**
   * CO-9. The Stop beacon (`navigator.sendBeacon`, empty body): sets `stopRequestedAt` while the answer is STREAMING
   * (D19), a no-op otherwise. 204 either way; another member's message → 404.
   */
  stop: defineEndpoint({
    id: "coach.messages.stop",
    method: "POST",
    path: "/api/coach/messages/{ref}/stop",
    auth: "owner",
    class: "W1",
    cache: "no-store",
    rateLimit: COACH_STOP_LIMIT,
    params: CoachStopParams,
    status: 204,
    maxBodyBytes: 256,
    summary: "Stops a coach answer that is still streaming",
  }),
} as const;
