// ADM-13 `POST /api/admin/reports/{ref}/resolve` (phase-12 plan §7.3, §4.15): `{ action: "dismiss" | "actioned" }` →
// the updated row; 409 `already_resolved` when it is no longer open. Audit `moderation.report_resolved { action,
// targetType }`, `admin_action`; the dashboard tiles go stale.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { afterAdminWrite } from "@/lib/admin/admin-action.server";
import { audit } from "@/lib/audit";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { resolveReport } from "@/lib/services/admin/reports";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...adminEndpoints.reportsResolve, gate: adminV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const result = await prisma.$transaction(async (tx) => {
    const t = rawDb(tx);
    const resolved = await resolveReport(t, ctx.params.ref, ctx.body, viewer, ctx.now);
    await audit(t, {
      category: "MODERATION",
      action: "moderation.report_resolved",
      actorKind: "ADMIN",
      actorUserId: viewer.id,
      targetType: "report",
      targetId: ctx.params.ref,
      requestId: ctx.requestId,
      meta: { action: ctx.body.action, targetType: resolved.targetType },
      at: ctx.now,
    });
    return resolved;
  });
  afterAdminWrite(ctx, { action: "moderation.report_resolved", entity: "report", fields: ["status"] });
  return result.row;
});
