// ADM-4a `PATCH /api/admin/positions/{ref}` and ADM-4b `DELETE /api/admin/positions/{ref}` (phase-12 plan §7.3, §4.11).
// The folder is P8's `[slug]` (its ADM-5 verify route lives under it and Next refuses two dynamic names at one level);
// the value is the position's REF (`AdminPositionParams`).
//
// PATCH needs `If-Match: "<version>"` (412 `precondition_failed` when stale) and goes through `upsertPosition()`.
// DELETE archives (`status = ARCHIVED`, `isActive = false`, so it leaves P8's public list) after a Clerk reverification
// (403 `reverification_required`). Both audit, emit `admin_action` and purge `tagsFor(position)` for the old and the
// new legend links, then the public pages behind those tags by path (lib/admin/catalog-paths.ts).
import { adminEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { afterAdminWrite } from "@/lib/admin/admin-action.server";
import { revalidateCatalogPaths } from "@/lib/admin/catalog-paths";
import { requireIfMatch } from "@/lib/admin/if-match";
import { audit } from "@/lib/audit";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { ADMIN_POSITIONS_COUNT_TAG } from "@/lib/data/admin/positions";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { archivePosition, upsertPosition } from "@/lib/services/admin/positions";
import { requireAdminReverification } from "@/lib/services/admin/users";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const PATCH = route({ ...adminEndpoints.positionsUpdate, gate: adminV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const version = requireIfMatch(ctx.req);
  const ref = ctx.params.slug;
  const result = await prisma.$transaction(async (tx) => {
    const t = rawDb(tx);
    const write = await upsertPosition(t, { mode: "update", ref, version, body: ctx.body }, ctx.now);
    if (write.fields.length) {
      await audit(t, {
        category: "CONTENT",
        action: "admin.position_updated",
        actorKind: "ADMIN",
        actorUserId: viewer.id,
        targetType: "chess_position",
        targetId: ref,
        requestId: ctx.requestId,
        meta: { title: write.row.title, status: write.row.status, fields: write.fields },
        at: ctx.now,
      });
    }
    return write;
  });
  afterAdminWrite(ctx, {
    action: "admin.position_updated",
    entity: "position",
    fields: result.fields,
    tags: [...result.tags, ADMIN_POSITIONS_COUNT_TAG],
  });
  if (result.fields.length) await revalidateCatalogPaths(result.tags);
  return result.row;
});

export const DELETE = route({ ...adminEndpoints.positionsArchive, gate: adminV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  await requireAdminReverification("Confirm it's you to archive this position.");
  const ref = ctx.params.slug;
  const result = await prisma.$transaction(async (tx) => {
    const t = rawDb(tx);
    const archived = await archivePosition(t, ref, ctx.now);
    await audit(t, {
      category: "CONTENT",
      action: "admin.position_archived",
      actorKind: "ADMIN",
      actorUserId: viewer.id,
      targetType: "chess_position",
      targetId: ref,
      requestId: ctx.requestId,
      meta: { title: archived.title, fields: ["status"] },
      at: ctx.now,
    });
    return archived;
  });
  afterAdminWrite(ctx, {
    action: "admin.position_archived",
    entity: "position",
    fields: ["status"],
    tags: [...result.tags, ADMIN_POSITIONS_COUNT_TAG],
  });
  await revalidateCatalogPaths(result.tags);
  return undefined;
});
