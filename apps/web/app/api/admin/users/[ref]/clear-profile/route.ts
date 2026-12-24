// `POST /api/admin/users/{ref}/clear-profile` (docs/native, 11-profile-settings-onboarding.md B13; the store rules ask
// for a way to remove objectionable content): `{ fields }` → `{ ref, cleared }`. Admin only, behind `admin-v3`. Audit
// `moderation.profile_cleared` (meta: the field names, never the text), `admin_action`, the profile and tournament
// purges, `profile:updated` to the member's devices, and the photo's object is deleted. Nothing to clear → 200 with an
// empty list and no audit row.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { afterAdminWrite } from "@/lib/admin/admin-action.server";
import { audit } from "@/lib/audit";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { rawDb } from "@/lib/games/snapshot.server";
import { emitProfileUpdated } from "@/lib/prefs/emit.server";
import { prisma } from "@/lib/prisma";
import { clearUserProfile } from "@/lib/services/admin/users";
import { deleteAvatarObject, purgePlayers } from "@/lib/services/profile";
import { purgeTournamentCdn, purgeTournamentsOfUser } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...adminEndpoints.usersClearProfile, gate: adminV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const out = await prisma.$transaction(async (tx) => {
    const t = rawDb(tx);
    const cleared = await clearUserProfile(t, ctx.params.ref, ctx.body.fields, ctx.now);
    if (cleared.cleared.length > 0) {
      await audit(t, {
        category: "MODERATION",
        action: "moderation.profile_cleared",
        actorKind: "ADMIN",
        actorUserId: viewer.id,
        targetType: "user",
        targetId: cleared.ref,
        requestId: ctx.requestId,
        meta: { fields: cleared.cleared.join(",") },
        at: ctx.now,
      });
    }
    return cleared;
  });
  if (out.cleared.length > 0) {
    purgePlayers([out.usernameKey], ctx.after);
    // The member's tournament results and standings read the live name and photo: their cached copies go too.
    const tags = await purgeTournamentsOfUser(out.id).catch(() => [] as string[]);
    if (tags.length > 0) ctx.after(() => purgeTournamentCdn(tags));
    const photo = out.oldAvatarKey;
    if (photo) ctx.after(() => deleteAvatarObject(photo));
    ctx.after(() => emitProfileUpdated(out.ref, out.cleared, ctx.now));
    afterAdminWrite(ctx, { action: "moderation.profile_cleared", entity: "user", fields: out.cleared });
  }
  return { ref: out.ref, cleared: out.cleared };
});
