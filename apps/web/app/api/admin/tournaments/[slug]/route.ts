// ADM-8c `GET /api/admin/tournaments/{slug}` and ADM-8d `PATCH …` (phase-12 plan §7.3, §4.14, §7.8). Admin only.
// GET: the edit form's model with `version` (= updatedAt epoch ms). PATCH (`If-Match: "<version>"`, 412
// `precondition_failed` when stale or missing): before the start only (409 `already_started`); a moved start moves the
// lobby, the late entry and the reminder rows; `rotateInviteCode` invalidates every shared link.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { getAdminTournament } from "@/lib/data/admin/tournaments";
import { tournamentDb } from "@/lib/data/tournaments";
import { updateTournament } from "@/lib/services/admin/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...adminEndpoints.tournamentsGet, gate: adminV3Gate }, async (ctx) => {
  const detail = await getAdminTournament(await tournamentDb(), ctx.params.slug, ctx.now, ctx.viewer!.id);
  if (!detail) throw new ApiError("not_found");
  return detail;
});

export const PATCH = route({ ...adminEndpoints.tournamentsUpdate, gate: adminV3Gate }, async (ctx) =>
  updateTournament({ viewer: ctx.viewer!, now: ctx.now, requestId: ctx.requestId, after: ctx.after, req: ctx.req }, ctx.params.slug, ctx.body),
);
