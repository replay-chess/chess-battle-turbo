// CO-5 GET /api/coach/messages/{ref} (phase-07 plan §5.3, §7.2): one of the viewer's coach messages, in any status
// (the recovery read after a dropped stream shows what was persisted). Another member's message → 404. One statement.
import { coachEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { assertCoachEnabled, coachEnabled } from "@/lib/coach/context.server";
import { getMessage } from "@/lib/coach/threads.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const GET = route({ ...coachEndpoints.message, gate: coachEnabled }, async (ctx) => {
  const viewer = ctx.viewer!;
  await assertCoachEnabled(viewer);
  const message = await getMessage(rawDb(prisma), viewer, ctx.params.ref);
  if (!message) throw new ApiError("not_found");
  return message;
});
