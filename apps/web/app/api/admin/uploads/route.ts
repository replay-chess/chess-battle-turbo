// ADM-9 `POST /api/admin/uploads` (phase-12 plan §7.3, §11.3 "Uploads"): a presigned R2 PUT for a legend portrait
// (P10's `lib/r2/presign.ts`; signed `content-type` and `content-length`, 300 s, key `legends/<legendRef>/<uuid>.<ext>`).
// Type, size (≤ 2 MB) and squareness (2 %) are the `UploadRequest` refinements (400). `admin-upload` 20 / 3600 s per
// admin (durable). 404 for a legend that does not exist; 503 `not_configured` without an R2 token. No audit row: the
// portrait is recorded when ADM-7 saves it.
import { adminEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { adminV3Gate } from "@/lib/auth/require-admin-page";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { legendExists } from "@/lib/services/admin/legends";
import { createPortraitUpload } from "@/lib/services/admin/uploads";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

export const POST = route({ ...adminEndpoints.uploadsCreate, gate: adminV3Gate }, async (ctx) => {
  if (!(await legendExists(rawDb(prisma), ctx.body.legendRef))) throw new ApiError("not_found", { message: "That legend does not exist." });
  return createPortraitUpload(ctx.body, ctx.now);
});
