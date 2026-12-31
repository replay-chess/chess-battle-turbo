// ADM-8e `POST /api/admin/tournaments/{slug}/cancel` (phase-12 plan §7.3, §7.8, D-D). Admin only. A tournament with
// players needs a fresh Clerk verification (403 `reverification_required`, P10's seam). LOBBY or ACTIVE → CANCELLED with
// the admin's reason (kept in the row, never sent to analytics); reminders skipped; running games finish unscored.
// 409 `already_ended`. After the commit: WS-7 (the socket clears its timers and pool and emits `tournament:cancelled`),
// purges, audit, PostHog.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { cancelAsAdmin } from "@/lib/services/admin/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...adminEndpoints.tournamentsCancel, gate: adminV3Gate }, async (ctx) =>
  cancelAsAdmin({ viewer: ctx.viewer!, now: ctx.now, requestId: ctx.requestId, after: ctx.after, req: ctx.req }, ctx.params.slug, ctx.body.reason),
);
