// ADM-8f `POST /api/admin/tournaments/{slug}/duplicate` (phase-12 plan §7.3). Admin only; Idempotency-Key required.
// The same tournament (name, clock, length, positions as snapshotted, visibility, host) with a new start (the create
// rules: ≥ now + 10 min, ≤ 60 days; the cap clamped to TOURNAMENT_MAX_PLAYERS). 201 `{ slug, ref, url }`.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { IDEMPOTENCY_REPLAYED_HEADER } from "@/lib/api/idempotency";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { duplicateTournament } from "@/lib/services/admin/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...adminEndpoints.tournamentsDuplicate, gate: adminV3Gate }, async (ctx) => {
  const out = await duplicateTournament(
    { viewer: ctx.viewer!, now: ctx.now, requestId: ctx.requestId, after: ctx.after, req: ctx.req },
    ctx.params.slug,
    ctx.body,
  );
  return respondWith(out.body, {
    status: 201,
    location: out.body.url,
    ...(out.replayed ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } } : {}),
  });
});
