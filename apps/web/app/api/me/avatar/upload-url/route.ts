// ME-8 `POST /api/me/avatar/upload-url` (phase-10 plan §7.1, §7.3; D11, D12): a presigned R2 PUT (5 minutes) for
// `avatars/{viewer.ref}/{uuid}.{ext}` whose signature covers `content-type` and `content-length` (the declared type and
// size). `avatar` 10 / 3600 s durable. No R2 token on the deployment → 503 `not_configured`.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { accountV3Gate, createAvatarUpload } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...accountEndpoints.meAvatarUploadUrl, gate: accountV3Gate }, async (ctx) =>
  createAvatarUpload(ctx.viewer!, ctx.body, ctx.now),
);
