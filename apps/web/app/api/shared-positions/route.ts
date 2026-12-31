// SP-1 `POST /api/shared-positions` (phase-09 plan §7.1, §7.5, §8.10, §11.1): a member shares a position at
// `/s/<code>`. Member only (402 otherwise, route()); flag `play-hub-v3` (404 while off: only flagged members create
// shares, interface check §0.3). Exactly one source: a practice slug (through the P8 seam), a raw FEN, or one of the
// viewer's own finished games at `sourcePly`. 403 someone else's game, 404 unknown slug or game, 409 `live_game`, 422
// `illegal_position`, 429 for the burst (5 / 60 s) or the durable daily cap (20 / 24 h, `share_daily_limit`).
// `Idempotency-Key` required (the dialog creates it when it opens): a replay answers the stored 201 with
// `Idempotent-Replayed: true`.
import { positionSharePath } from "@repo/contracts/http/play-paths";
import { playEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { IDEMPOTENCY_REPLAYED_HEADER, readIdempotencyKey, requestHash, withIdempotency } from "@/lib/api/idempotency";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { createShare, positionSharesEnabledFor } from "@/lib/data/shares.api";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { appUrl } from "@/lib/site-url";

export const dynamic = "force-dynamic";

export const POST = route(playEndpoints.sharedPositionCreate, async (ctx) => {
  const viewer = ctx.viewer!;
  if (!(await positionSharesEnabledFor(viewer))) throw new ApiError("not_found");
  const key = readIdempotencyKey(ctx.req.headers, { required: true })!;
  const out = await withIdempotency(
    rawDb(prisma),
    { userId: viewer.id, key, route: playEndpoints.sharedPositionCreate.id, hash: requestHash(ctx.body), now: ctx.now },
    async () => {
      const created = await createShare(viewer, ctx.body);
      return { status: 201, body: { code: created.code, url: appUrl(positionSharePath(created.code)) } };
    },
  );
  return respondWith(out.body, {
    status: 201,
    location: `/api/shared-positions/${out.body.code}`,
    ...(out.replayed ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } } : {}),
  });
});
