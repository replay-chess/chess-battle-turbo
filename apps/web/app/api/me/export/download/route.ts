// ME-13c `GET /api/me/export/download` (phase-10 plan §7.1, §7.3): 302 to a 10-minute presigned GET of the member's
// READY archive on the private bucket (`response-content-disposition: attachment`). 404 `not_found` when there is no
// ready export, 410 `gone` once it expired. `Cache-Control: private, no-store` (a shared device never replays it).
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { exportDownloadLocation } from "@/lib/services/export";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...accountEndpoints.meExportDownload, gate: accountV3Gate }, async (ctx) => {
  const location = await exportDownloadLocation(ctx.viewer!, { now: ctx.now, after: ctx.after });
  return new Response(null, { status: 302, headers: { location, "cache-control": "private, no-store" } });
});
