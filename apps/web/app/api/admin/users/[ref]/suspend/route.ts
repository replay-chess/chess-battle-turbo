// ADM-14 `POST /api/admin/users/{ref}/suspend` (phase-12 plan §7.3, §4.15, §11.3; interface check D-D):
// `{ suspended, reason }` → `{ ref, suspended }`. Needs a Clerk reverification (403 `reverification_required`); refuses
// the viewer (403 `forbidden {reason: "self"}`) and the last active admin (409 `last_admin`). Writes
// `users."isActive"`; after the commit the Clerk ban/unban and claims sync run through the moderation seam, which never
// reaches Clerk outside a Vercel dev/production deployment. Audit `moderation.user_suspended { suspended }` (the reason
// text is never stored or sent), `admin_action`, the member's public profile purge (`player:<username>`, P10).
import { adminEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { getRouteDeps } from "@/lib/api/context";
import { afterAdminWrite } from "@/lib/admin/admin-action.server";
import { audit } from "@/lib/audit";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { purgePlayers } from "@/lib/services/profile";
import { applyClerkModeration, requireAdminReverification, setUserSuspended } from "@/lib/services/admin/users";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...adminEndpoints.usersSuspend, gate: adminV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const { suspended } = ctx.body;
  // Self is refused before the step-up (no reverification prompt for a request that can never succeed).
  if (ctx.params.ref === viewer.ref) {
    throw new ApiError("forbidden", { message: "You can't suspend yourself.", details: { reason: "self" } });
  }
  await requireAdminReverification(suspended ? "Confirm it's you to suspend this member." : "Confirm it's you to restore this member.");
  const target = await prisma.$transaction(async (tx) => {
    const t = rawDb(tx);
    const changed = await setUserSuspended(t, viewer, ctx.params.ref, suspended);
    await audit(t, {
      category: "MODERATION",
      action: "moderation.user_suspended",
      actorKind: "ADMIN",
      actorUserId: viewer.id,
      targetType: "user",
      targetId: changed.ref,
      requestId: ctx.requestId,
      meta: { suspended },
      at: ctx.now,
    });
    return changed;
  });
  purgePlayers([target.usernameKey], ctx.after);
  ctx.after(async () => {
    try {
      await applyClerkModeration(target, suspended, ctx.now);
    } catch (err) {
      getRouteDeps().log("warn", "admin.clerk_moderation_failed", { reason: err instanceof Error ? err.name : "unknown" });
    }
  });
  afterAdminWrite(ctx, { action: "moderation.user_suspended", entity: "user", fields: ["isActive"] });
  return { ref: target.ref, suspended };
});
