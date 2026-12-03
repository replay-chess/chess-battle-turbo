// ME-6a `GET /api/me/profile` and ME-6b `PATCH /api/me/profile` (phase-10 plan §7.1, §7.3, §8.16; D11). Signed in
// (members and non-members), `no-store`. The PATCH verifies an uploaded avatar with a HEAD on the object (own key
// prefix, ≤ 2 MiB, webp/png/jpeg), writes the row and one audit_logs row in a transaction, then purges
// `player:{usernameKey}`, emits `profile:updated` and deletes the previous avatar in `after()`.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate, getMyProfile, updateMyProfile } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const GET = route({ ...accountEndpoints.meProfileGet, gate: accountV3Gate }, async (ctx) =>
  getMyProfile(rawDb(prisma), ctx.viewer!, ctx.now),
);

export const PATCH = route({ ...accountEndpoints.meProfileUpdate, gate: accountV3Gate }, async (ctx) =>
  updateMyProfile(ctx.viewer!, ctx.body, { now: ctx.now, requestId: ctx.requestId, after: ctx.after }),
);
