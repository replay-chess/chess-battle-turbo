// CO-8 GET /api/coach/suggestions?scope=general (phase-07 plan §4.4, §5.5, §7.2): the palette's Ask chips. Cache tier
// `private-etag`: `private, no-cache` + a strong ETag over the JSON, 304 on a match, never `max-age` (AP-04).
import { coachEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { assertCoachEnabled, coachEnabled } from "@/lib/coach/context.server";
import { buildGeneralSuggestions } from "@/lib/coach/suggestions.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const GET = route({ ...coachEndpoints.suggestions, gate: coachEnabled }, async (ctx) => {
  const viewer = ctx.viewer!;
  await assertCoachEnabled(viewer);
  return buildGeneralSuggestions(rawDb(prisma), viewer, ctx.now);
});
