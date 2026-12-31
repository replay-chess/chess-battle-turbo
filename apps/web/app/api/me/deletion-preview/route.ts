// ME-14 `GET /api/me/deletion-preview` (phase-10 plan §7.1, §7.3, §4.13): what deleting the account removes (games,
// Mistake Bank positions, linked accounts), whether a membership is active (the modal's warning) and the blockers
// (`in_game`, `last_admin`, `hosting_tournament`). One statement (lib/services/account-deletion.ts). `no-store`; the
// modal fetches it on open (staleTime 0). 404 while `account-v3` is off for the viewer.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { getDeletionPreview } from "@/lib/services/account-deletion";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...accountEndpoints.meDeletionPreview, gate: accountV3Gate }, async (ctx) =>
  getDeletionPreview(rawDb(prisma), ctx.viewer!, ctx.now),
);
