// CO-2 GET /api/coach/threads/{ref}/messages?before&limit (phase-07 plan §5.1, §7.2): an older page of one of the
// viewer's coach threads (items oldest → newest; `nextCursor` null when nothing is older). Ownership in SQL: another
// member's thread is a 404. A malformed cursor → 400 on `before`. One statement.
import { coachEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { assertCoachEnabled, coachEnabled } from "@/lib/coach/context.server";
import { getThreadPage } from "@/lib/coach/threads.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const GET = route({ ...coachEndpoints.threadMessages, gate: coachEnabled }, async (ctx) => {
  const viewer = ctx.viewer!;
  await assertCoachEnabled(viewer);
  const page = await getThreadPage(rawDb(prisma), viewer, ctx.params.ref, { before: ctx.query.before, limit: ctx.query.limit });
  if (!page) throw new ApiError("not_found");
  return page;
});
