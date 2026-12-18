// ADM-8a `GET /api/admin/tournaments?status&cursor&limit` and ADM-8b `POST /api/admin/tournaments` (phase-12 plan §7.3,
// §4.13, §4.14, D12-18). Admin only (the route wrapper checks the DB role; the Clerk claim is never trusted alone),
// no-store, noindex; 404 while `admin-v3` is off (every ADM-8 route, D-P12-13). GET: every visibility and status, newest start first, `meta.total` on page 1. POST
// (Idempotency-Key required): lib/services/admin/tournaments.ts `createTournament`; 201 `{ slug, ref, url, inviteUrl }`;
// a replay answers the stored body with `Idempotent-Replayed: true`; 422 `idempotency_key_reused` for another body.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { IDEMPOTENCY_REPLAYED_HEADER } from "@/lib/api/idempotency";
import { paged } from "@/lib/api/paged";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { listAdminTournaments } from "@/lib/data/admin/tournaments";
import { tournamentDb } from "@/lib/data/tournaments";
import { createTournament } from "@/lib/services/admin/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...adminEndpoints.tournamentsList, gate: adminV3Gate }, async (ctx) => {
  const page = await listAdminTournaments(await tournamentDb(), {
    phase: ctx.query.status ?? null,
    cursor: ctx.query.cursor ?? null,
    limit: ctx.query.limit,
    now: ctx.now,
    adminId: ctx.viewer!.id,
  });
  return paged(page.rows, page.nextCursor, page.total);
});

export const POST = route({ ...adminEndpoints.tournamentsCreate, gate: adminV3Gate }, async (ctx) => {
  const out = await createTournament({ viewer: ctx.viewer!, now: ctx.now, requestId: ctx.requestId, after: ctx.after, req: ctx.req }, ctx.body);
  return respondWith(out.body, {
    status: 201,
    location: out.body.url,
    ...(out.replayed ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } } : {}),
  });
});
