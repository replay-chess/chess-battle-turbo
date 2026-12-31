// ME-12b `DELETE /api/me/blocks/{username}` (phase-10 plan §7.1, §7.3): removes the viewer's block (204 either way).
// `blocks:changed {blocked:false}` to the viewer's own room when a block was removed. `block` 30 / 3600 s durable.
import { usernameKeyOf } from "@repo/contracts/http/profile.rules";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate, unblockPlayer } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const DELETE = route({ ...accountEndpoints.meBlockDelete, gate: accountV3Gate }, async (ctx) => {
  await unblockPlayer(rawDb(prisma), ctx.viewer!, usernameKeyOf(ctx.params.username), {
    now: ctx.now,
    requestId: ctx.requestId,
    after: ctx.after,
  });
});
