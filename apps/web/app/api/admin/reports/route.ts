// ADM-12 `GET /api/admin/reports?status=open|actioned|dismissed&cursor` (phase-12 plan §7.3, §4.15): P5's `reports`
// table by status, newest first.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { paged } from "@/lib/api/paged";
import { route } from "@/lib/api/route";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { listReports } from "@/lib/data/admin/reports";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...adminEndpoints.reportsList, gate: adminV3Gate }, async (ctx) => {
  const page = await listReports(rawDb(prisma), ctx.query);
  return paged(page.items, page.nextCursor);
});
