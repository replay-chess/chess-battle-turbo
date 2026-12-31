// ADM-2 `GET /api/admin/activity?category&cursor&limit≤50` (phase-12 plan §7.3, §4.10): the Recent activity feed from
// `audit_logs`, formatted on the server (never an email).
import { adminEndpoints } from "@repo/contracts/http/registry";
import { paged } from "@/lib/api/paged";
import { route } from "@/lib/api/route";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { listActivity } from "@/lib/data/admin/activity";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...adminEndpoints.activity, gate: adminV3Gate }, async (ctx) => {
  const page = await listActivity(rawDb(prisma), ctx.query);
  return paged(page.items, page.nextCursor);
});
