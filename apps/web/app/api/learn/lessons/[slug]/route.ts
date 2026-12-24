// GET /api/learn/lessons/{slug} (native N3): the whole lesson and the viewer's progress in it, for a client that does not
// render `/learn/lessons/<slug>`. Member only, `private, no-store`, no rate limit. The lesson comes from the cached
// catalogue (0 statements once warm), the progress from one PK read. 404 for an unknown or unpublished lesson and while
// `learn-v3` is off (IC §0.7). A GET writes nothing: progress is POST /api/learn/lessons/{slug}/progress.
import { learnEndpoints } from "@repo/contracts/http/registry";
import type { LessonProgressState } from "@repo/contracts/http/learn";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { getLessonPayload } from "@/lib/data/catalog/lessons";
import { lessonsIndex } from "@/lib/data/catalog/volumes";
import { getLessonProgress, type ProgressState } from "@/lib/data/learn";
import { getFlags } from "@/lib/flags";
import { statusWire } from "@/lib/learn/progress.server";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

const toProgress = (p: ProgressState): LessonProgressState => ({
  status: statusWire(p.status),
  lastPly: p.lastPly,
  contentVersion: p.contentVersion,
  bestStars: p.bestStars,
  lastStars: p.lastStars,
  attempts: p.attempts,
  checkpoints: p.checkpoints,
});

export const GET = route(learnEndpoints.lesson, async (ctx) => {
  const viewer = ctx.viewer!;
  if (!(await getFlags(viewer))["learn-v3"]) throw new ApiError("not_found");
  const [lesson, index] = await Promise.all([getLessonPayload(ctx.params.slug), lessonsIndex()]);
  const row = index.get(ctx.params.slug);
  if (!lesson || !row) throw new ApiError("not_found");
  const progress = await getLessonProgress(viewer, row.id);
  return { lesson, progress: progress && toProgress(progress) };
});
