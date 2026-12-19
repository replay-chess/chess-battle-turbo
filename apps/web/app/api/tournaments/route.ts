// TOU-1 `GET /api/tournaments?tab=live|upcoming|finished&cursor&limit` (phase-12 plan §7.2, §5.2, D12-8, D12-9).
// Public: the same bytes for every viewer (no session read). `counts` on page 1 only (CA AP-38), `meta.nextCursor`
// pages; invite-only, cancelled and legacy (no slug) tournaments are never listed. Data Cache 15 s
// (`tournaments:list`), CDN public-short.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { tournamentsV3EnvGate } from "@/lib/flags/tournaments-v3.server";
import { route } from "@/lib/api/route";
import { listTournaments, withNextCursor } from "@/lib/data/tournaments";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...tournamentsEndpoints.list, envGate: tournamentsV3EnvGate }, async (ctx) => {
  const { data, nextCursor } = await listTournaments(ctx.query.tab, ctx.query.cursor ?? null, ctx.query.limit, ctx.now);
  return withNextCursor(data, nextCursor);
});
