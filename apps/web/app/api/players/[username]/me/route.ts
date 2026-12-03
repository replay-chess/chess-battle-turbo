// PLY-7 `GET /api/players/{username}/me` (phase-10 plan §7.1, §7.3, §8.7, §8.8; D1, D4, D8): the viewer's relation to
// a player: block state, canChallenge, the presence ticket and the head-to-head. Signed in, `no-store`. One statement
// (both block directions + the h2h aggregate on the viewer's rows) after the data-cached target; the ticket is an HMAC
// (no DB). A target that blocked the viewer reads exactly like a private profile (the block is never revealed).
import { usernameKeyOf } from "@repo/contracts/http/profile.rules";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { getPlayerTarget, playerViewerOf, readViewerRelation } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate } from "@/lib/services/profile";
import { permanentRedirect, presenceTicketFor, renamedLocation } from "@/lib/services/players-route";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...accountEndpoints.playerViewer, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const db = rawDb(prisma);
  const target = await getPlayerTarget(db, usernameKeyOf(ctx.params.username), ctx.now);
  if (target.kind === "renamed") return permanentRedirect(renamedLocation(ctx.req, ctx.params.username, target.username));
  if (target.kind === "missing") throw new ApiError("not_found", { message: "No player with that username." });
  const targetId = BigInt(target.userId);
  const relation = targetId === viewer.id ? null : await readViewerRelation(db, viewer.id, targetId);
  const dto = playerViewerOf({
    viewer: { ref: viewer.ref, member: viewer.entitlement.member },
    target: { ref: target.ref, visibility: target.visibility, isActive: true },
    relation: relation ?? { viewerBlocked: false, targetBlocked: false, counts: null, recent: [] },
    presenceTicket: (allowed) => (allowed ? presenceTicketFor(viewer.ref, target.ref, ctx.now) : null),
    now: ctx.now,
  });
  if (!dto) throw new ApiError("not_found", { message: "No player with that username." });
  return dto;
});
