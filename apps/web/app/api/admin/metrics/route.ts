// ADM-1 `GET /api/admin/metrics` (phase-12 plan §7.3, §4.10): the dashboard tiles, one statement, Data Cache 60 s.
// Admin only (route()'s `admin` mode: 401 signed out, 403 for everyone else); 404 while `admin-v3` is off.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { getAdminMetrics } from "@/lib/data/admin/metrics";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...adminEndpoints.metrics, gate: adminV3Gate }, async (ctx) =>
  getAdminMetrics(ctx.viewer!.user.timeZone ?? "UTC", ctx.now),
);
