// ME-12a `POST /api/me/blocks {username}` (phase-10 plan §7.1, §7.3; §4.2 "Note on blocking"): blocks a player
// (idempotent, 201). `blocks:changed` goes to the BLOCKER's own room only; the socket server drops its cached block set
// for that member when the event passes through `/internal/emit` (the matchmaker never pairs them). Self → 400
// `validation_failed {reason:"self"}`; unknown → 404. `block` 30 / 3600 s durable.
import { usernameKeyOf } from "@repo/contracts/http/profile.rules";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate, blockPlayer } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...accountEndpoints.meBlockCreate, gate: accountV3Gate }, async (ctx) => {
  const data = await blockPlayer(rawDb(prisma), ctx.viewer!, usernameKeyOf(ctx.body.username), {
    now: ctx.now,
    requestId: ctx.requestId,
    after: ctx.after,
  });
  return respondWith(data, { status: 201 });
});
