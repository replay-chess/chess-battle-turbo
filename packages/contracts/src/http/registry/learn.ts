import { defineEndpoint } from "../endpoint";
import {
  DrillCompleteBody,
  DrillCompleteOut,
  LESSON_PROGRESS_MAX_BODY_BYTES,
  LessonDetail,
  LessonProgressBody,
  LessonProgressOut,
  LessonProgressQuery,
  LessonProgressSummary,
  LessonSlugParams,
  OpeningDrillParams,
} from "../learn";
import { TRAIN_WRITE_LIMIT } from "../train";

/**
 * Phase-08 plan §7.3 LRN-1–3 (P8b) and native N3. Every route is `auth: "member"` and `no-store`, takes `ctx.now`, and
 * answers `404 not_found` (all of them, also while `learn-v3` is off, IC §0.7). Writes share P5's `train-write` bucket
 * (`TRAIN_WRITE_LIMIT`, burst). Handlers: WEB/app/api/learn/** (WP-7: LRN-1/2, WP-8: LRN-3).
 */
export const learnEndpoints = {
  /** LRN-1. One statement joined in memory with `lessonsIndex()`; `legend=<unknown>` → 404. */
  progress: defineEndpoint({
    id: "learn.progress",
    method: "GET",
    path: "/api/learn/progress",
    auth: "member",
    class: "R1",
    cache: "no-store",
    query: LessonProgressQuery,
    response: LessonProgressSummary,
    errors: ["not_found"],
    summary: "The viewer's lesson progress for one legend or all legends",
  }),
  /**
   * Native N3: the whole lesson and the member's progress in it, as `/learn/lessons/<slug>` renders them. 404 for an
   * unknown or unpublished lesson.
   */
  lesson: defineEndpoint({
    id: "learn.lessons.get",
    method: "GET",
    path: "/api/learn/lessons/{slug}",
    auth: "member",
    class: "R1",
    cache: "no-store",
    params: LessonSlugParams,
    response: LessonDetail,
    errors: ["not_found"],
    summary: "One lesson with its steps and the viewer's progress in it",
  }),
  /**
   * LRN-2. Natural idempotency (runId + lastSeq, D8-4); beacon-capable (`text/plain` JSON, ≤ 8 KB). 409
   * `conflict {reason: "content_version_mismatch", details: {contentVersion}}` when the lesson changed.
   */
  lessonProgress: defineEndpoint({
    id: "learn.lessons.progress",
    method: "POST",
    path: "/api/learn/lessons/{slug}/progress",
    auth: "member",
    class: "W1",
    cache: "no-store",
    rateLimit: TRAIN_WRITE_LIMIT,
    params: LessonSlugParams,
    body: LessonProgressBody,
    response: LessonProgressOut,
    errors: ["not_found", "conflict"],
    maxBodyBytes: LESSON_PROGRESS_MAX_BODY_BYTES,
    summary: "Applies a batch of lesson events (start, checkpoint, position, complete)",
  }),
  /**
   * LRN-3. Natural idempotency on `clientAttemptId`; creates or reviews the `OPENING` card (D8-10). 409
   * `conflict {reason: "drill_not_available"}` for a line under 4 plies.
   */
  openingDrill: defineEndpoint({
    id: "learn.openings.drill",
    method: "POST",
    path: "/api/learn/openings/{slug}/drill",
    auth: "member",
    class: "W1",
    cache: "no-store",
    rateLimit: TRAIN_WRITE_LIMIT,
    params: OpeningDrillParams,
    body: DrillCompleteBody,
    response: DrillCompleteOut,
    errors: ["not_found", "conflict"],
    maxBodyBytes: 4_096,
    summary: "Saves a finished opening drill as an Opening card review",
  }),
} as const;
