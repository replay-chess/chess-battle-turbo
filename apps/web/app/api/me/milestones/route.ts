// ME-21 `GET /api/me/milestones` (phase-10 plan §7.1, §8.9): the viewer's achieved milestones and NEXT goals.
// `private-etag`.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { readMilestones } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...accountEndpoints.meMilestones, gate: accountV3Gate }, async (ctx) =>
  readMilestones(rawDb(prisma), ctx.viewer!.id, ctx.now),
);
