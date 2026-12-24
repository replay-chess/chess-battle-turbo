// POST /api/learn/lessons/{slug}/progress (phase-08 plan §7.3 LRN-2, §8.7, D8-4): the lesson outbox flush. Member only;
// natural idempotency (`runId` + `lastSeq`); beacon-capable (`text/plain` JSON ≤ 8 KB, route() parses any body as
// JSON); `train-write` 120 / 60 s (P5's bucket). 404 for an unknown or unpublished lesson and while `learn-v3` is off;
// 400 `validation_failed` for a checkpoint ply that is not one of the lesson's or a position outside its plies; 409
// `conflict {reason: content_version_mismatch, details: {contentVersion}}` when the lesson changed under the player.
// After the commit (`after()`): the server events `learn_lesson_started`, `learn_lesson_checkpoint`,
// `learn_lesson_completed`. The entry, `from`, is the body's (the apps, native N4), else `?from=` of the player page's
// Referer (the web); unknown → "legend".
import { learnEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { nextLesson } from "@/lib/data/learn";
import { getFlags } from "@/lib/flags";
import { captureLessonEvents } from "@/lib/learn/events.server";
import { applyLessonProgress, lessonEventIssues, lessonFacts, lessonFromOf, runStars, statusWire } from "@/lib/learn/progress.server";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route(learnEndpoints.lessonProgress, async (ctx) => {
  const viewer = ctx.viewer!;
  if (!(await getFlags(viewer))["learn-v3"]) throw new ApiError("not_found");
  const lesson = await lessonFacts(ctx.params.slug);
  if (!lesson) throw new ApiError("not_found");
  const issues = lessonEventIssues(ctx.body.events, lesson);
  if (issues.length) {
    throw new ApiError("validation_failed", { fields: Object.fromEntries(issues.map((i) => [i.path, i.message])) });
  }
  const out = await applyLessonProgress(viewer, lesson, ctx.body, ctx.now);
  const from = ctx.body.from ?? lessonFromOf(ctx.req.headers.get("referer"), new URL(ctx.req.url).origin);
  const stars = runStars(out.row, ctx.body.runId);
  const next = stars !== null ? await nextLesson(viewer, lesson, from) : null;
  const r = out.result;
  ctx.after(() =>
    captureLessonEvents(
      [
        ...(r.started ? [{ event: "learn_lesson_started" as const, props: { slug: lesson.slug, resume: r.started.resume, from: from ?? "legend", attempt_no: Math.min(10_000, r.started.attemptNo) } }] : []),
        ...r.checkpoints.map((c) => ({ event: "learn_lesson_checkpoint" as const, props: { slug: lesson.slug, ply: c.ply, result: c.result } })),
        ...(r.completion
          ? [
              {
                event: "learn_lesson_completed" as const,
                props: {
                  slug: lesson.slug,
                  stars: r.completion.stars,
                  best_stars: out.row.bestStars,
                  hints_count: r.completion.hints,
                  shown_count: r.completion.shown,
                  first_try_count: r.completion.firstTry,
                  duration_s: Math.min(86_400, Math.round(r.completion.durationMs / 1000)),
                  attempts: Math.min(10_000, out.row.attempts),
                },
              },
            ]
          : []),
      ],
      viewer.ref,
    ),
  );
  return {
    status: statusWire(out.row.status),
    lastPly: out.row.lastPly,
    stars,
    bestStars: out.row.bestStars,
    attempts: out.row.attempts,
    milestone: out.milestone ? ("first_lesson" as const) : null,
    next,
    planDone: out.planDone,
  };
});
