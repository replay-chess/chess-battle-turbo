// ADM-7 `PATCH /api/admin/legends/{ref}` (phase-12 plan §7.3, §4.12): edit a legend and its portrait. Needs
// `If-Match: "<version>"` (412 `precondition_failed` when stale); 409 `name_taken`; a portrait URL must lie under the
// legend's media prefix and exist (HEAD), with its licence (and a source unless `own`). Audit `admin.legend_updated`
// and/or `admin.legend_portrait_replaced`, `admin_action`, then `tagsFor(legend)` and the legend pages' paths.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { afterAdminWrite } from "@/lib/admin/admin-action.server";
import { requireIfMatch } from "@/lib/admin/if-match";
import { audit } from "@/lib/audit";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { revalidateLegendPages, updateLegend } from "@/lib/services/admin/legends";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const PATCH = route({ ...adminEndpoints.legendsUpdate, gate: adminV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const version = requireIfMatch(ctx.req);
  const ref = ctx.params.ref;
  const result = await prisma.$transaction(async (tx) => {
    const t = rawDb(tx);
    const write = await updateLegend(t, ref, version, ctx.body, ctx.now);
    const base = { category: "CONTENT", actorKind: "ADMIN", actorUserId: viewer.id, targetType: "legend", targetId: ref, requestId: ctx.requestId, at: ctx.now } as const;
    if (write.portrait) {
      await audit(t, { ...base, action: "admin.legend_portrait_replaced", meta: { name: write.row.name, fields: ["profilePhotoUrl"], licence: write.portrait.licence } });
    }
    if (write.fields.length) {
      await audit(t, { ...base, action: "admin.legend_updated", meta: { name: write.row.name, fields: write.fields } });
    }
    return write;
  });
  if (result.portrait) afterAdminWrite(ctx, { action: "admin.legend_portrait_replaced", entity: "legend", fields: ["profilePhotoUrl"], tags: result.tags });
  if (result.fields.length) afterAdminWrite(ctx, { action: "admin.legend_updated", entity: "legend", fields: result.fields, tags: result.tags });
  // In the handler (not after()): Next flushes a route handler's path revalidations with its response.
  if (result.portrait || result.fields.length) await revalidateLegendPages(result.slug);
  return result.row;
});
