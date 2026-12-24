// `POST /api/admin/shares/{code}/take-down`: a reported shared position goes off for everybody (docs/native/
// BACKEND-COMPLIANCE.md C14; the Terms promise that reports are handled within 24 hours). Admin only, behind
// `admin-v3`. The page, SP-2 and the preview image are purged as after the owner's Stop Sharing. Audit
// `moderation.share_taken_down` (the code only, never the note). A repeat purges again and answers `takenDown: false`,
// without a second audit row.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { afterAdminWrite } from "@/lib/admin/admin-action.server";
import { audit } from "@/lib/audit";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { purgePositionShare, takeDownPositionShare } from "@/lib/data/shares.api";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...adminEndpoints.sharesTakeDown, gate: adminV3Gate }, async (ctx) => {
  const { code } = ctx.params;
  const { revokedNow } = await prisma.$transaction(async (tx) => {
    const t = rawDb(tx);
    const out = await takeDownPositionShare(t, code);
    if (out.revokedNow) {
      await audit(t, {
        category: "MODERATION",
        action: "moderation.share_taken_down",
        actorKind: "ADMIN",
        actorUserId: ctx.viewer!.id,
        targetType: "share",
        targetId: code,
        requestId: ctx.requestId,
        at: ctx.now,
      });
    }
    return out;
  });
  purgePositionShare(ctx, code);
  if (revokedNow) afterAdminWrite(ctx, { action: "moderation.share_taken_down", entity: "share", fields: [] });
  return { code, takenDown: revokedNow };
});
