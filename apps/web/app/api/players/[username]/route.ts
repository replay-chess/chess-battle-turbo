// PLY-1 `GET /api/players/{username}` (phase-10 plan §7.1, §7.3; D1, D2): a player's public profile. `auth:"public"`,
// reads no session, the same body for every caller: CDN 60 s + swr 300 under `player:{usernameKey}`. A renamed handle
// answers 308 to `/api/players/{new}`; a PRIVATE target the limited projection; `account-v3` off (for anon) → 404.
import { playerCacheTag } from "@repo/contracts/http/players";
import { usernameKeyOf } from "@repo/contracts/http/profile.rules";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { getPublicPlayer } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { requireAccountV3 } from "@/lib/services/profile";
import { permanentRedirect, renamedLocation } from "@/lib/services/players-route";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(accountEndpoints.playerGet, async (ctx) => {
  await requireAccountV3(null);
  const key = usernameKeyOf(ctx.params.username);
  ctx.cacheTags(playerCacheTag(key));
  const result = await getPublicPlayer(rawDb(prisma), key, ctx.now);
  if (result.kind === "renamed") return permanentRedirect(renamedLocation(ctx.req, ctx.params.username, result.username));
  if (result.kind === "missing") throw new ApiError("not_found", { message: "No player with that username." });
  return result.body;
});
