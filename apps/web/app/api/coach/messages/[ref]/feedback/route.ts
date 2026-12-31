// CO-7 POST /api/coach/messages/{ref}/feedback (phase-07 plan §7.2): thumbs up or down on one of the viewer's coach
// answers, upsert (last write wins); a reason and note only with a thumbs-down. 204; not the viewer's answer → 404.
import { coachEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { assertCoachEnabled, coachEnabled } from "@/lib/coach/context.server";
import { setFeedback } from "@/lib/coach/threads.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const POST = route({ ...coachEndpoints.feedback, gate: coachEnabled }, async (ctx) => {
  const viewer = ctx.viewer!;
  await assertCoachEnabled(viewer);
  if (!(await setFeedback(rawDb(prisma), viewer, ctx.params.ref, ctx.body))) throw new ApiError("not_found");
  return undefined;
});
