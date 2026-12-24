// GET /api/me/profile/overview (native 11 B4): the viewer's own profile page as data: the body `/u/<own username>`
// renders, live (every source, strengths, private profiles too). PLY-1 is the public body, which leaves those out.
// `private-etag` over the body. 404 `no_username` until the member picks one. Writes nothing.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { loadOwnProfile } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...accountEndpoints.meProfileOverview, gate: accountV3Gate }, async (ctx) => {
  const own = await loadOwnProfile(rawDb(prisma), ctx.viewer!.id, ctx.now);
  if (!own) throw new ApiError("not_found", { message: "Pick a username first.", details: { reason: "no_username" } });
  return own.body;
});
