// ME-13a `POST /api/me/export` and ME-13b `GET /api/me/export` (phase-10 plan §7.1, §7.3, §8.13). POST queues one
// export per 24 h (409 `in_flight` while one is queued or running; 429 `export_daily_limit` from the newest row) and
// answers 202 with the queued status; the worker builds the ZIP and emits `export:ready`. GET is the status the
// Account page polls while the socket is down (`private-etag`: `"<viewer ref>-<export ref>.<status>"`, a 304 while nothing changed).
import { accountEndpoints } from "@repo/contracts/http/registry";
import { viewerEtag } from "@/lib/api/etag";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { exportEtag, getExportStatus, requestExport } from "@/lib/services/export";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...accountEndpoints.meExportCreate, gate: accountV3Gate }, async (ctx) =>
  requestExport(ctx.viewer!, { now: ctx.now, after: ctx.after }),
);

export const GET = route({ ...accountEndpoints.meExportGet, gate: accountV3Gate }, async (ctx) => {
  const status = await getExportStatus(rawDb(prisma), ctx.viewer!, ctx.now);
  return respondWith(status, { etag: viewerEtag(ctx.viewer!, exportEtag(status)) });
});
