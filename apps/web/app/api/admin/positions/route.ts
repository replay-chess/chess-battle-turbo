// ADM-3a `GET /api/admin/positions?q&status&legend&cursor&limit≤50` and ADM-3b `POST /api/admin/positions`
// (phase-12 plan §7.3, §4.11, §5.7). The list is keyset-paged with `meta.total` on page 1 (a count cached 60 s); a search
// (`q`) uses the `admin-search` bucket. Create goes through `upsertPosition()` (the scraper import's writer too): the
// exact §8.10 FEN messages (422 `illegal_position`), 409 `fen_taken` with the existing ref and title, a draft from the
// start position when no FEN is sent. Audit `admin.position_created`, `admin_action`, P8's tag purge.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { paged, shouldCountTotal } from "@/lib/api/paged";
import { route } from "@/lib/api/route";
import { afterAdminWrite } from "@/lib/admin/admin-action.server";
import { audit } from "@/lib/audit";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { ADMIN_POSITIONS_COUNT_TAG, cachedAdminPositionsCount, listAdminPositions } from "@/lib/data/admin/positions";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { upsertPosition } from "@/lib/services/admin/positions";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(
  { ...adminEndpoints.positionsList, gate: adminV3Gate, rateLimitWhen: (pre) => Boolean(pre.rawQuery.q) },
  async (ctx) => {
    const db = rawDb(prisma);
    const [page, total] = await Promise.all([
      listAdminPositions(db, ctx.query),
      shouldCountTotal(ctx.query) ? cachedAdminPositionsCount(db, ctx.query) : Promise.resolve(undefined),
    ]);
    return paged(page.items, page.nextCursor, total);
  },
);

export const POST = route({ ...adminEndpoints.positionsCreate, gate: adminV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const result = await prisma.$transaction(async (tx) => {
    const t = rawDb(tx);
    const write = await upsertPosition(t, { mode: "create", body: ctx.body }, ctx.now);
    await audit(t, {
      category: "CONTENT",
      action: "admin.position_created",
      actorKind: "ADMIN",
      actorUserId: viewer.id,
      targetType: "chess_position",
      targetId: write.row.ref,
      requestId: ctx.requestId,
      meta: { title: write.row.title, status: write.row.status, fields: write.fields },
      at: ctx.now,
    });
    return write;
  });
  afterAdminWrite(ctx, {
    action: "admin.position_created",
    entity: "position",
    fields: result.fields,
    tags: [...result.tags, ADMIN_POSITIONS_COUNT_TAG],
  });
  return result.row;
});
