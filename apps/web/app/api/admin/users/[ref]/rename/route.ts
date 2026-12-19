// ADM-15 `POST /api/admin/users/{ref}/rename` (phase-12 plan §4.15 "Rename (`INAPPROPRIATE_NAME`) is offered … when P10's
// username column exists", O12-9; verify-1 UI finding 13): `{ username }` → `{ ref, username }`. Admin only, behind
// `admin-v3`. P10's username rules apply (pattern, reserved names, a handle another member holds or held in the last 90
// days → 409 `username_taken`) except the member's own 30-day cooldown. The old handle goes to `username_history`.
// Audit `moderation.user_renamed` (meta: no names; the handles are public but the report is the record), `admin_action`,
// the profile purge of both handles (P10) and P10's `profile:updated` to the member's devices.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { afterAdminWrite } from "@/lib/admin/admin-action.server";
import { audit } from "@/lib/audit";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { rawDb } from "@/lib/games/snapshot.server";
import { emitProfileUpdated } from "@/lib/prefs/emit.server";
import { prisma } from "@/lib/prisma";
import { renameUser } from "@/lib/services/admin/users";
import { purgePlayers } from "@/lib/services/profile";
import { purgeTournamentCdn, purgeTournamentsOfUser } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...adminEndpoints.usersRename, gate: adminV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const out = await prisma.$transaction(async (tx) => {
    const t = rawDb(tx);
    const renamed = await renameUser(t, ctx.params.ref, ctx.body.username, ctx.now);
    if (renamed.changed) {
      await audit(t, {
        category: "MODERATION",
        action: "moderation.user_renamed",
        actorKind: "ADMIN",
        actorUserId: viewer.id,
        targetType: "user",
        targetId: renamed.ref,
        requestId: ctx.requestId,
        meta: {},
        at: ctx.now,
      });
    }
    return renamed;
  });
  if (out.changed) {
    purgePlayers([out.oldKey, out.key], ctx.after);
    // The member's tournament results and standings read the live handle: their cached copies go too.
    const tags = await purgeTournamentsOfUser(out.id).catch(() => [] as string[]);
    if (tags.length > 0) ctx.after(() => purgeTournamentCdn(tags));
    ctx.after(() => emitProfileUpdated(out.ref, ["username"], ctx.now));
    afterAdminWrite(ctx, { action: "moderation.user_renamed", entity: "user", fields: ["username"] });
  }
  return { ref: out.ref, username: out.username };
});
