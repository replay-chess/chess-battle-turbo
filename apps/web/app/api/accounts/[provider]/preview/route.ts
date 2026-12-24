// GET /api/accounts/{provider}/preview?username= (native 11 B3): the onboarding Confirm step's data, as
// `/onboarding/confirm` renders it: the account's profile card and its newest rated games. Chess.com goes through ACC-2's
// cached lookup and shares its limits (10 / 60 s per user, 30 / 60 s per IP); 404 for a handle that does not exist, 409
// `linked_elsewhere` when another member holds a verified link. Lichess reads the viewer's own link: 404 without one.
// `recent` is null when the provider could not be read. `no-store`; writes nothing. `import-v3` off → 404.
import { accountsEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { requireImportFlag } from "@/lib/accounts/flag";
import { getAccountPreview } from "@/lib/data/accounts";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

export const GET = route(accountsEndpoints.preview, async (ctx) => {
  const viewer = ctx.viewer!;
  await requireImportFlag(viewer);
  const { provider } = ctx.params;
  if (provider === "chesscom" && !ctx.query.username) {
    throw new ApiError("validation_failed", { fields: { username: "Required for Chess.com" } });
  }
  return getAccountPreview(viewer, provider, ctx.query.username ?? null, { db: rawDb(prisma), now: ctx.now });
});
