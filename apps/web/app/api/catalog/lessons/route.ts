// GET /api/catalog/lessons[?v=] (native N2): the learning path (≤ 5) and every published lesson as list rows, from the
// cached lessons and legends volumes (0 statements once they are warm). Public and Clerk-free. Empty lists, never a 404,
// while nothing is published. A lesson's content is GET /api/learn/lessons/{slug} (members).
import { catalogEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { legendCards, legendMinPositions } from "@/lib/catalog/legends";
import { lessonsDataOf } from "@/lib/data/catalog/lesson-list";
import { getCatalogVersion, legendsVolume, lessonsIndexVolume } from "@/lib/data/catalog/volumes";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(catalogEndpoints.lessons, async (ctx) => {
  const [lessons, legends, version] = await Promise.all([lessonsIndexVolume(), legendsVolume(), getCatalogVersion()]);
  ctx.cacheVersion(version);
  return lessonsDataOf(lessons.data, legendCards(legends.data, { minPositions: legendMinPositions(), mediaUrl: process.env.NEXT_PUBLIC_MEDIA_URL }));
});
