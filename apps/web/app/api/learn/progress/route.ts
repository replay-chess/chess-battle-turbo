// GET /api/learn/progress (phase-08 plan §7.3 LRN-1, §5.2 `learn.progress(scope)`): the viewer's lesson progress for one
// legend (`?legend=<slug>`, the legend page's member island) or every legend (`?scope=all`, the Train hub row). Member
// only, `private, no-store`, no rate limit. One statement (Q-L3, the viewer's rows by PK prefix) joined in memory with
// the cached `lessonsIndex()`; an unknown legend slug is 404 (a known legend without a published lesson answers an
// empty entry). 404 while `learn-v3` is off (IC §0.7): flags never gate authorisation, so membership is checked first.
import { learnEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { legendsVolume } from "@/lib/data/catalog/volumes";
import { getLessonProgressSummary, legendSummaryOf } from "@/lib/data/learn";
import { getFlags } from "@/lib/flags";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(learnEndpoints.progress, async (ctx) => {
  const viewer = ctx.viewer!;
  if (!(await getFlags(viewer))["learn-v3"]) throw new ApiError("not_found");
  const summary = await getLessonProgressSummary(viewer);
  const q = ctx.query;
  if (!("legend" in q)) return summary;
  const legend = (await legendsVolume()).data.find((l) => l.slug === q.legend);
  if (!legend) throw new ApiError("not_found");
  return legendSummaryOf(summary, legend);
});
